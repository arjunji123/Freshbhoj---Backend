import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface RateLimitHit {
  count: number;
  /** True while `count <= max`. */
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters stored in Postgres (`rate_limit_buckets`), so limits are
 * shared across every serverless instance with no Redis required. One atomic
 * UPSERT per hit - no read-modify-write race between concurrent requests.
 */
@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);
  private lastSweep = 0;

  constructor(private readonly prisma: PrismaService) {}

  /** Count one hit against `key`; the window starts at the first hit. */
  async hit(key: string, max: number, windowSeconds: number): Promise<RateLimitHit> {
    try {
      return await this.dbHit(key, max, windowSeconds);
    } catch (e) {
      this.degraded(e);
      return this.memHit(key, max, windowSeconds);
    }
  }

  private async dbHit(key: string, max: number, windowSeconds: number): Promise<RateLimitHit> {
    const rows = await this.prisma.$queryRaw<{ count: number; ttl: number }[]>`
      INSERT INTO "rate_limit_buckets" ("key", "count", "expiresAt")
      VALUES (${key}, 1, (NOW() AT TIME ZONE 'UTC') + (${windowSeconds} * INTERVAL '1 second'))
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "rate_limit_buckets"."expiresAt" <= (NOW() AT TIME ZONE 'UTC') THEN 1 ELSE "rate_limit_buckets"."count" + 1 END,
        "expiresAt" = CASE WHEN "rate_limit_buckets"."expiresAt" <= (NOW() AT TIME ZONE 'UTC')
                           THEN (NOW() AT TIME ZONE 'UTC') + (${windowSeconds} * INTERVAL '1 second')
                           ELSE "rate_limit_buckets"."expiresAt" END
      RETURNING "count", CEIL(EXTRACT(EPOCH FROM ("expiresAt" - (NOW() AT TIME ZONE 'UTC'))))::int AS ttl`;
    const row = rows[0];
    void this.sweep();
    return { count: row.count, allowed: row.count <= max, retryAfterSeconds: Math.max(row.ttl, 1) };
  }

  /** Current count without incrementing (0 when the window has lapsed). */
  async peek(key: string): Promise<{ count: number; retryAfterSeconds: number }> {
    try {
      return await this.dbPeek(key);
    } catch (e) {
      this.degraded(e);
      return this.memPeek(key);
    }
  }

  private async dbPeek(key: string): Promise<{ count: number; retryAfterSeconds: number }> {
    const rows = await this.prisma.$queryRaw<{ count: number; ttl: number }[]>`
      SELECT "count", CEIL(EXTRACT(EPOCH FROM ("expiresAt" - (NOW() AT TIME ZONE 'UTC'))))::int AS ttl
      FROM "rate_limit_buckets"
      WHERE "key" = ${key} AND "expiresAt" > (NOW() AT TIME ZONE 'UTC')`;
    if (!rows.length) return { count: 0, retryAfterSeconds: 0 };
    return { count: rows[0].count, retryAfterSeconds: Math.max(rows[0].ttl, 1) };
  }

  async reset(key: string): Promise<void> {
    this.mem.delete(key);
    try {
      await this.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" = ${key}`;
    } catch (e) {
      this.degraded(e);
    }
  }

  // ── In-memory fallback (per instance) ─────────────────────────────────────
  // Only used if the table is unreachable / not migrated yet, so a missing migration
  // degrades to per-instance limiting instead of taking OTP login down with a 500.
  private readonly mem = new Map<string, { count: number; exp: number }>();
  private lastDegradedLog = 0;

  private degraded(e: unknown) {
    if (Date.now() - this.lastDegradedLog > 60_000) {
      this.lastDegradedLog = Date.now();
      this.logger.error(`rate_limit_buckets unavailable (did you run prisma migrate deploy?), using in-memory limiter: ${(e as Error)?.message?.slice(0, 200)}`);
    }
  }

  private memHit(key: string, max: number, windowSeconds: number): RateLimitHit {
    const now = Date.now();
    if (this.mem.size > 5000) for (const [k, v] of this.mem) if (v.exp <= now) this.mem.delete(k);
    let e = this.mem.get(key);
    if (!e || e.exp <= now) e = { count: 0, exp: now + windowSeconds * 1000 };
    e.count += 1;
    this.mem.set(key, e);
    return { count: e.count, allowed: e.count <= max, retryAfterSeconds: Math.max(Math.ceil((e.exp - now) / 1000), 1) };
  }

  private memPeek(key: string): { count: number; retryAfterSeconds: number } {
    const e = this.mem.get(key);
    if (!e || e.exp <= Date.now()) return { count: 0, retryAfterSeconds: 0 };
    return { count: e.count, retryAfterSeconds: Math.max(Math.ceil((e.exp - Date.now()) / 1000), 1) };
  }

  /** Hit and throw a 429 (with Retry-After seconds in the body) when over the limit. */
  async consumeOrThrow(key: string, max: number, windowSeconds: number, message: string): Promise<void> {
    const r = await this.hit(key, max, windowSeconds);
    if (!r.allowed) this.tooMany(message, r.retryAfterSeconds);
  }

  tooMany(message: string, retryAfterSeconds: number): never {
    throw new HttpException(
      { message, code: 'RATE_LIMITED', retryAfterSeconds },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Opportunistic cleanup, at most once a minute per instance. */
  private async sweep() {
    if (Date.now() - this.lastSweep < 60_000) return;
    this.lastSweep = Date.now();
    try {
      await this.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "expiresAt" < (NOW() AT TIME ZONE 'UTC')`;
    } catch (e) {
      this.degraded(e);
    }
  }

  // ── OTP policy (shared by customer and kitchen login, and account deletion) ─

  private readonly SEND_PER_PHONE = 5; // per hour
  private readonly SEND_PER_IP = 60; // per hour (generous: carrier NAT shares IPs)
  private readonly VERIFY_FAIL_WINDOW = 15 * 60; // lockout length
  private readonly VERIFY_FAIL_PER_IP = 100; // wrong codes per IP per window

  /** Per-phone (5/h) and per-IP (20/h) cap on OTP SMS sends. Throws 429. */
  async assertOtpSendAllowed(scope: string, phone: string, ip: string): Promise<void> {
    // Dev/test mode: no real SMS is sent (fixed OTP 123456), so there is nothing to protect
    // and repeated test logins must not be throttled. Same guard as app.config `otp.devMode`:
    // never honoured when NODE_ENV=production.
    if (process.env.OTP_DEV_MODE === 'true' && process.env.NODE_ENV !== 'production') return;
    await this.consumeOrThrow(
      `otpsend:${scope}:${phone}`,
      this.SEND_PER_PHONE,
      3600,
      'Too many OTP requests for this number. Please wait before requesting again.',
    );
    await this.consumeOrThrow(
      `otpsend-ip:${ip}`,
      this.SEND_PER_IP,
      3600,
      'Too many OTP requests from this network. Please try again later.',
    );
  }

  /** Throws 429 if this phone (or IP) is locked out after too many wrong codes. */
  async assertOtpVerifyAllowed(scope: string, phone: string, ip: string, maxAttempts: number): Promise<void> {
    const [p, i] = await Promise.all([
      this.peek(`otpfail:${scope}:${phone}`),
      this.peek(`otpfail-ip:${ip}`),
    ]);
    if (p.count >= maxAttempts) {
      this.tooMany(
        `Too many incorrect OTP attempts. Try again in ${Math.ceil(p.retryAfterSeconds / 60)} minute(s) or request a new OTP later.`,
        p.retryAfterSeconds,
      );
    }
    if (i.count >= this.VERIFY_FAIL_PER_IP) {
      this.tooMany('Too many incorrect OTP attempts from this network. Please try again later.', i.retryAfterSeconds);
    }
  }

  /** Record a wrong code. Returns how many tries are left before lockout. */
  async recordOtpFailure(scope: string, phone: string, ip: string, maxAttempts: number): Promise<number> {
    const [p] = await Promise.all([
      this.hit(`otpfail:${scope}:${phone}`, maxAttempts, this.VERIFY_FAIL_WINDOW),
      this.hit(`otpfail-ip:${ip}`, this.VERIFY_FAIL_PER_IP, this.VERIFY_FAIL_WINDOW),
    ]);
    return Math.max(maxAttempts - p.count, 0);
  }

  async clearOtpFailures(scope: string, phone: string): Promise<void> {
    await this.reset(`otpfail:${scope}:${phone}`);
  }
}
