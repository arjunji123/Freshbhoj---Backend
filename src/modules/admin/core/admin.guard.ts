import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../../prisma/prisma.service';
import { ADMIN_PERM_KEY, ADMIN_RESOURCE_KEY, OWNER_TOKEN_VERSION_KEY } from '../admin.constants';
import { AdminPermission, defaultAction, describePermission, roleCan } from './admin-permissions';
import { AdminTokenService } from './admin-token.service';

/** What a route needs, from route-level @AdminPerm or controller resource + HTTP-method default. */
export function resolvePermission(reflector: Reflector, ctx: ExecutionContext, method: string): AdminPermission | undefined {
  const explicit = reflector.getAllAndOverride<AdminPermission | undefined>(ADMIN_PERM_KEY, [ctx.getHandler(), ctx.getClass()]);
  if (explicit) return explicit;
  const resource = reflector.get<string | undefined>(ADMIN_RESOURCE_KEY, ctx.getClass());
  return resource ? (`${resource}:${defaultAction(method)}` as AdminPermission) : undefined;
}

/**
 * Accepts ONLY admin tokens (aud + typ verified), re-checks the staff account on every request (so rotate / deactivate /
 * delete / role change apply immediately), then enforces the route's permission. Attaches `req.admin`.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly tokens: AdminTokenService,
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    this.tokens.assertConfigured();
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
    if (!match) throw new UnauthorizedException('Admin authentication required');
    const p = this.tokens.verify(match[1].trim());

    let admin: { adminId: string | null; name: string; role: any; exp: number; tv: number };
    if (p.adminId) {
      const acc = await this.prisma.adminAccount.findUnique({
        where: { id: p.adminId },
        select: { id: true, name: true, role: true, isActive: true, tokenVersion: true },
      });
      if (!acc || !acc.isActive || acc.tokenVersion !== (p.tv ?? 0)) throw new UnauthorizedException('Admin session is no longer valid. Sign in again.');
      admin = { adminId: acc.id, name: acc.name, role: acc.role, exp: p.exp, tv: acc.tokenVersion };
    } else {
      const row = await this.prisma.appConfig.findUnique({ where: { key: OWNER_TOKEN_VERSION_KEY }, select: { value: true } });
      const tv = typeof row?.value === 'number' ? row.value : 0;
      if (tv !== (p.tv ?? 0)) throw new UnauthorizedException('Admin session is no longer valid. Sign in again.');
      admin = { adminId: null, name: 'Owner', role: 'OWNER', exp: p.exp, tv };
    }
    req.admin = admin;

    const need = resolvePermission(this.reflector, context, req.method);
    if (!need) throw new ForbiddenException({ message: 'This admin route has no permission declared', code: 'ADMIN_FORBIDDEN' });
    if (!roleCan(admin.role, need)) {
      throw new ForbiddenException({
        message: `Your role (${admin.role}) is not allowed to ${describePermission(need)}.`,
        code: 'ADMIN_FORBIDDEN',
        permission: need,
        role: admin.role,
      });
    }
    return true;
  }
}
