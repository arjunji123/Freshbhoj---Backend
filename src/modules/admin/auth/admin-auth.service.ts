import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { OWNER_TOKEN_VERSION_KEY } from '../admin.constants';
import { AdminAuditService } from '../audit/admin-audit.service';
import { AdminActor } from '../core/admin-actor';
import { AdminRole, permissionsOf } from '../core/admin-permissions';
import { AdminTokenService } from '../core/admin-token.service';
import { burnDummyVerify, parseStaffCode, verifySecret } from '../staff/staff-codes';

const IP_MAX = 5;
const IP_WINDOW = 15 * 60;
const GLOBAL_MAX = 20;
const GLOBAL_WINDOW = 60 * 60;
const FAIL_DELAY_MS = 500;
/** Per-account throttle: this many wrong secrets for ONE staff code id lock that account for ACCOUNT_LOCK_MINUTES. */
export const ACCOUNT_MAX_FAILS = 5;
export const ACCOUNT_LOCK_MINUTES = 15;

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly tokens: AdminTokenService,
    private readonly limits: RateLimitService,
    private readonly audit: AdminAuditService,
    private readonly prisma: PrismaService,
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

    const staff = parseStaffCode(code);
    const who = staff ? await this.checkStaff(staff, ip) : this.tokens.codeMatches(code) ? ({ role: 'OWNER', name: 'Owner' } as const) : null;

    if (!who) {
      await Promise.all([
        this.limits.hit(ipKey, IP_MAX, IP_WINDOW),
        this.limits.hit(globalKey, GLOBAL_MAX, GLOBAL_WINDOW),
      ]);
      await this.audit.log({ action: 'auth.login_failed', entityType: 'Admin', summary: 'Failed admin login', ip, actor: null });
      await new Promise((r) => setTimeout(r, FAIL_DELAY_MS));
      throw new UnauthorizedException('Invalid access code');
    }

    await this.limits.reset(ipKey);
    if ('id' in who) {
      await this.audit.log({ action: 'auth.login', entityType: 'Admin', entityId: who.id, summary: `Admin login: ${who.name} (${who.role})`, ip, actor: { id: who.id, name: who.name, role: who.role } });
      return { ...this.tokens.issue({ role: who.role, adminId: who.id, tv: who.tokenVersion }), role: who.role, name: who.name };
    }
    await this.audit.log({ action: 'auth.login', entityType: 'Admin', summary: 'Admin login: Owner', ip, actor: { id: null, name: 'Owner', role: 'OWNER' } });
    return { ...this.tokens.issue({ role: 'OWNER', tv: await this.ownerTokenVersion() }), role: 'OWNER' as AdminRole, name: 'Owner' };
  }

  /** Looks the account up by its non-secret id (one indexed read), enforces the per-account lock, verifies the secret. */
  private async checkStaff(c: { prefix: string; secret: string }, ip: string) {
    const acc = await this.prisma.adminAccount.findUnique({ where: { codePrefix: c.prefix } });
    if (!acc) {
      await burnDummyVerify(c.secret);
      return null;
    }
    if (acc.lockedUntil && acc.lockedUntil > new Date()) {
      this.limits.tooMany('This account is temporarily locked after too many failed attempts.', Math.ceil((acc.lockedUntil.getTime() - Date.now()) / 1000));
    }
    const ok = await verifySecret(c.secret, acc.codeHash);
    if (!ok || !acc.isActive) {
      // An inactive account is indistinguishable from a wrong code to the caller.
      if (!ok) {
        const fails = acc.failedAttempts + 1;
        const lock = fails >= ACCOUNT_MAX_FAILS;
        await this.prisma.adminAccount.update({
          where: { id: acc.id },
          data: { failedAttempts: lock ? 0 : fails, ...(lock && { lockedUntil: new Date(Date.now() + ACCOUNT_LOCK_MINUTES * 60_000) }) },
        });
      }
      return null;
    }
    await this.prisma.adminAccount.update({ where: { id: acc.id }, data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date(), lastLoginIp: ip } });
    return { id: acc.id, name: acc.name, role: acc.role as AdminRole, tokenVersion: acc.tokenVersion };
  }

  private async ownerTokenVersion(): Promise<number> {
    const row = await this.prisma.appConfig.findUnique({ where: { key: OWNER_TOKEN_VERSION_KEY }, select: { value: true } });
    return typeof row?.value === 'number' ? row.value : 0;
  }

  /** Who am I + what may I do (the UI hides/disables controls from `permissions`). */
  async me(admin: { adminId: string | null; name: string; role: AdminRole; exp: number }) {
    const acc = admin.adminId
      ? await this.prisma.adminAccount.findUnique({ where: { id: admin.adminId }, select: { note: true, createdAt: true, lastLoginAt: true, lastLoginIp: true } })
      : null;
    return {
      adminId: admin.adminId,
      name: admin.name,
      role: admin.role,
      isOwner: admin.role === 'OWNER',
      permissions: permissionsOf(admin.role),
      expiresAt: new Date(admin.exp * 1000).toISOString(),
      account: acc,
    };
  }

  /** Invalidates every token ever issued to this admin (all devices). */
  async logoutAll(admin: AdminActor) {
    if (admin.id) {
      await this.prisma.adminAccount.update({ where: { id: admin.id }, data: { tokenVersion: { increment: 1 } } });
    } else {
      const next = (await this.ownerTokenVersion()) + 1;
      await this.prisma.appConfig.upsert({ where: { key: OWNER_TOKEN_VERSION_KEY }, create: { key: OWNER_TOKEN_VERSION_KEY, value: next }, update: { value: next } });
    }
    return { ok: true };
  }
}
