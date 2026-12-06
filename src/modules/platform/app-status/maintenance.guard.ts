import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { AppStatusService } from './app-status.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Writes that must keep working in maintenance: token refresh, logout, admin panel, health. */
const ALLOWED_PREFIXES = ['/admin', '/health'];
const ALLOWED_SUFFIXES = ['/token/refresh', '/logout'];

/** Global guard: during maintenance every customer/kitchen WRITE answers 503 `{ code: 'MAINTENANCE' }`. Reads stay open. */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly status: AppStatusService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    if (!req || SAFE_METHODS.has(String(req.method).toUpperCase())) return true;
    const path = String(req.path ?? req.url ?? '').split('?')[0].replace(/^\/api\/v\d+/, '').replace(/\/+$/, '');
    if (ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) return true;
    if (ALLOWED_SUFFIXES.some((s) => path.endsWith(s))) return true;
    const s = await this.status.getSettings();
    if (!this.status.isMaintenanceActive(s)) return true;
    throw new HttpException(
      { statusCode: 503, message: s.maintenance.message, code: 'MAINTENANCE', endsAt: s.maintenance.endsAt },
      503,
    );
  }
}
