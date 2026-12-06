import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AdminTokenService } from './admin-token.service';

/** Accepts ONLY admin tokens (aud + typ verified). Attaches `req.admin`. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly tokens: AdminTokenService) {}

  canActivate(context: ExecutionContext): boolean {
    this.tokens.assertConfigured();
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
    if (!match) throw new UnauthorizedException('Admin authentication required');
    req.admin = this.tokens.verify(match[1].trim());
    return true;
  }
}
