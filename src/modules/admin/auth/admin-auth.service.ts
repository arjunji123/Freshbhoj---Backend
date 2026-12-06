import { Injectable, UnauthorizedException } from '@nestjs/common';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { AdminAuditService } from '../audit/admin-audit.service';
import { AdminTokenService } from '../core/admin-token.service';

const IP_MAX = 5;
const IP_WINDOW = 15 * 60;
const GLOBAL_MAX = 20;
const GLOBAL_WINDOW = 60 * 60;
const FAIL_DELAY_MS = 500;

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly tokens: AdminTokenService,
    private readonly limits: RateLimitService,
    private readonly audit: AdminAuditService,
  ) {}

  async login(code: string, ip: string) {
    this.tokens.assertConfigured();

    // Deliberately NOT bypassed by OTP_DEV_MODE.
    const ipKey = `adminfail:ip:${ip}`;
    const globalKey = 'adminfail:global';
    const [i, g] = await Promise.all([this.limits.peek(ipKey), this.limits.peek(globalKey)]);
    if (i.count >= IP_MAX) {
      this.limits.tooMany('Too many failed attempts. Try again later.', i.retryAfterSeconds);
    }
    if (g.count >= GLOBAL_MAX) {
      this.limits.tooMany('Too many failed attempts. Try again later.', g.retryAfterSeconds);
    }

    if (!this.tokens.codeMatches(code)) {
      await Promise.all([
        this.limits.hit(ipKey, IP_MAX, IP_WINDOW),
        this.limits.hit(globalKey, GLOBAL_MAX, GLOBAL_WINDOW),
      ]);
      await this.audit.log({ action: 'auth.login_failed', entityType: 'Admin', summary: 'Failed admin login', ip });
      await new Promise((r) => setTimeout(r, FAIL_DELAY_MS));
      throw new UnauthorizedException('Invalid access code');
    }

    await this.limits.reset(ipKey);
    await this.audit.log({ action: 'auth.login', entityType: 'Admin', summary: 'Admin login', ip });
    return this.tokens.issue();
  }
}
