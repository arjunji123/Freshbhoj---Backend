import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/**
 * V0 ops-tool auth: a single shared secret, since there's no admin user
 * system yet (see the "ops console will own approval in Phase 2" note this
 * replaces). Deliberately fails closed — if ADMIN_SECRET isn't configured,
 * every request is rejected rather than silently left open.
 */
@Injectable()
export class AdminSecretGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const configured = this.configService.get<string>('app.adminSecret');
    if (!configured) {
      throw new UnauthorizedException('Admin access is not configured');
    }

    const request = context.switchToHttp().getRequest();
    const provided = request.headers['x-admin-secret'];
    const a = Buffer.from(typeof provided === 'string' ? provided : '');
    const b = Buffer.from(configured);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid admin secret');
    }

    return true;
  }
}
