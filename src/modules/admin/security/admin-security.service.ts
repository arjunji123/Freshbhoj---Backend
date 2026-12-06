import { sqlUtc } from '../../../common/utils/sql-time';
import { ConflictException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { AdminBadRequest, CSV_MAX_ROWS, dateRangeFilter } from '../common';
import { maskPhone } from '../common/mask';
import { ForceLogoutAllDto, ListOtpLogsQuery, ListSessionsQuery, OTP_SORT, RevokeSubjectDto, SESSION_SORT } from './admin-security.dto';

/** What the viewers return. NEVER the OTP hash, refresh-token value/hash, or a full phone (except the audited reveal). */
@Injectable()
export class AdminSecurityService {
  constructor(private readonly prisma: PrismaService) {}

  // ── OTP logs ──────────────────────────────────────────────────────────────

  private otpWhere(q: ListOtpLogsQuery): Prisma.OtpLogWhereInput {
    const and: Prisma.OtpLogWhereInput[] = [];
    const range = dateRangeFilter(q.from, q.to);
    if (range) and.push({ createdAt: range });
    if (q.purpose) and.push({ purpose: q.purpose });
    const now = new Date();
    if (q.status === 'USED') and.push({ isUsed: true });
    // attempts >= maxAttempts cannot be expressed as a column-to-column filter in Prisma: handled in SQL below.
    if (q.status === 'EXPIRED') and.push({ isUsed: false, expiresAt: { lte: now } });
    if (q.status === 'PENDING') and.push({ isUsed: false, expiresAt: { gt: now } });
    const digits = q.q?.replace(/\D/g, '');
    if (digits) and.push({ phone: { contains: digits } });
    return and.length ? { AND: and } : {};
  }

  private otpItem(r: { id: string; phone: string; purpose: string; attempts: number; maxAttempts: number; isUsed: boolean; expiresAt: Date; createdAt: Date; ipAddress: string | null; userId: string | null }) {
    const status = r.isUsed ? 'USED' : r.attempts >= r.maxAttempts ? 'LOCKED' : r.expiresAt <= new Date() ? 'EXPIRED' : 'PENDING';
    return {
      id: r.id, phone: maskPhone(r.phone), purpose: r.purpose, status, attempts: r.attempts, maxAttempts: r.maxAttempts,
      ip: r.ipAddress, userId: r.userId, createdAt: r.createdAt, expiresAt: r.expiresAt,
    };
  }

  async otpLogs(q: ListOtpLogsQuery, csv = false) {
    if (q.sort && !OTP_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, OTP_SORT);
    let where = this.otpWhere(q);
    if (q.status === 'LOCKED' || q.status === 'PENDING' || q.status === 'EXPIRED') {
      // LOCKED = not used and attempts >= maxAttempts (a column-to-column comparison Prisma cannot express): raw ids, bounded.
      const ids = (await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "otp_logs" WHERE "isUsed" = false AND "attempts" >= "maxAttempts" ORDER BY "createdAt" DESC LIMIT 5000`)).map((i) => i.id);
      where = { AND: [where, { id: q.status === 'LOCKED' ? { in: ids } : { notIn: ids } }] };
    }
    const page = q.page ?? 1;
    const limit = csv ? CSV_MAX_ROWS : q.limit ?? 20;
    const dir = q.order ?? 'desc';
    const orderBy = [{ [q.sort ?? 'createdAt']: dir }, { id: 'asc' as const }];
    const select = { id: true, phone: true, purpose: true, attempts: true, maxAttempts: true, isUsed: true, expiresAt: true, createdAt: true, ipAddress: true, userId: true };
    const [rows, total] = await Promise.all([
      this.prisma.otpLog.findMany({ where, orderBy, select, skip: csv ? 0 : (page - 1) * limit, take: limit }),
      csv ? Promise.resolve(0) : this.prisma.otpLog.count({ where }),
    ]);
    const items = rows.map((r) => this.otpItem(r));
    return csv ? { items } : { items, meta: buildPageMeta(page, limit, total) };
  }

  /** The only way to see a full phone number here. The controller route is audited (who + which row, never the number). */
  async revealOtpPhone(id: string) {
    const r = await this.prisma.otpLog.findUnique({ where: { id }, select: { id: true, phone: true } });
    if (!r) throw new NotFoundException(`OTP log ${id} not found`);
    return { id: r.id, phone: r.phone };
  }

  // ── Sessions (refresh tokens) ─────────────────────────────────────────────

  private sessionSource(q: ListSessionsQuery): Prisma.Sql {
    const sub = q.subjectId ? Prisma.sql`AND s."subjectId" = ${q.subjectId}` : Prisma.empty;
    return Prisma.sql`(
      SELECT 'customer'::text AS "type", rt."id", rt."userId" AS "subjectId", u."fullName" AS "subjectName", u."phone" AS "phone",
             rt."deviceInfo", rt."ipAddress", rt."createdAt", rt."expiresAt", rt."isRevoked"
      FROM "refresh_tokens" rt JOIN "users" u ON u."id" = rt."userId"
      UNION ALL
      SELECT 'kitchen'::text, krt."id", krt."accountId", COALESCE(k."name", ka."ownerName"), ka."phone",
             krt."deviceInfo", NULL::text, krt."createdAt", krt."expiresAt", krt."isRevoked"
      FROM "kitchen_refresh_tokens" krt JOIN "kitchen_accounts" ka ON ka."id" = krt."accountId" LEFT JOIN "kitchens" k ON k."accountId" = ka."id"
    ) s WHERE TRUE ${sub}`;
  }

  async sessions(q: ListSessionsQuery, csv = false) {
    if (q.sort && !SESSION_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, SESSION_SORT);
    const range = dateRangeFilter(q.from, q.to);
    const conds: Prisma.Sql[] = [];
    if (q.type) conds.push(Prisma.sql`s."type" = ${q.type}`);
    if (range?.gte) conds.push(Prisma.sql`s."createdAt" >= ${sqlUtc(range.gte)}`);
    if (range?.lt) conds.push(Prisma.sql`s."createdAt" < ${sqlUtc(range.lt)}`);
    if (q.state === 'revoked') conds.push(Prisma.sql`s."isRevoked" = true`);
    if (q.state === 'expired') conds.push(Prisma.sql`s."isRevoked" = false AND s."expiresAt" <= NOW() AT TIME ZONE 'UTC'`);
    if (q.state === 'active') conds.push(Prisma.sql`s."isRevoked" = false AND s."expiresAt" > NOW() AT TIME ZONE 'UTC'`);
    const t = q.q?.trim();
    if (t) {
      const like = `%${t.replace(/[%_\\]/g, '\\$&')}%`;
      const digits = t.replace(/\D/g, '');
      conds.push(digits.length >= 3
        ? Prisma.sql`(s."phone" LIKE ${`%${digits}%`} OR s."subjectName" ILIKE ${like} OR s."ipAddress" ILIKE ${like})`
        : Prisma.sql`(s."subjectName" ILIKE ${like} OR s."deviceInfo" ILIKE ${like} OR s."ipAddress" ILIKE ${like})`);
    }
    const extra = conds.length ? Prisma.sql` AND ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
    const dir = q.order === 'asc' ? Prisma.raw('ASC') : Prisma.raw('DESC');
    const col = Prisma.raw(`s."${q.sort ?? 'createdAt'}"`);
    const page = q.page ?? 1;
    const limit = csv ? CSV_MAX_ROWS : q.limit ?? 20;
    const src = this.sessionSource(q);
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT s.* FROM ${src}${extra} ORDER BY ${col} ${dir}, s."id" ASC LIMIT ${limit} OFFSET ${csv ? 0 : (page - 1) * limit}`),
      csv ? Promise.resolve([{ n: 0 }]) : this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM ${src}${extra}`),
    ]);
    const now = Date.now();
    const items = rows.map((r) => ({
      id: r.id, type: r.type as 'customer' | 'kitchen', subjectId: r.subjectId, subjectName: r.subjectName ?? null, phone: maskPhone(r.phone),
      device: r.deviceInfo ?? null, ip: r.ipAddress ?? null,
      // Refresh tokens rotate on use (old one revoked, new one issued), so createdAt of the live row = last use.
      issuedAt: r.createdAt, expiresAt: r.expiresAt, revoked: r.isRevoked,
      state: r.isRevoked ? 'revoked' : new Date(r.expiresAt).getTime() <= now ? 'expired' : 'active',
    }));
    return csv ? { items } : { items, meta: buildPageMeta(page, limit, count[0].n) };
  }

  async revokeSession(type: 'customer' | 'kitchen', id: string) {
    const row = type === 'customer'
      ? await this.prisma.refreshToken.findUnique({ where: { id }, select: { isRevoked: true } })
      : await this.prisma.kitchenRefreshToken.findUnique({ where: { id }, select: { isRevoked: true } });
    if (!row) throw new NotFoundException('Session not found');
    if (row.isRevoked) throw new ConflictException('Session is already revoked.');
    if (type === 'customer') await this.prisma.refreshToken.update({ where: { id }, data: { isRevoked: true } });
    else await this.prisma.kitchenRefreshToken.update({ where: { id }, data: { isRevoked: true } });
    return { ok: true, revokedSessions: 1 };
  }

  async revokeSubject(dto: RevokeSubjectDto) {
    if (dto.type === 'customer') {
      if (!(await this.prisma.user.findUnique({ where: { id: dto.subjectId }, select: { id: true } }))) throw new NotFoundException('User not found');
      const r = await this.prisma.refreshToken.updateMany({ where: { userId: dto.subjectId, isRevoked: false }, data: { isRevoked: true } });
      return { ok: true, revokedSessions: r.count };
    }
    if (!(await this.prisma.kitchenAccount.findUnique({ where: { id: dto.subjectId }, select: { id: true } }))) throw new NotFoundException('Kitchen account not found');
    const r = await this.prisma.kitchenRefreshToken.updateMany({ where: { accountId: dto.subjectId, isRevoked: false }, data: { isRevoked: true } });
    return { ok: true, revokedSessions: r.count };
  }

  /** Kill switch: every customer and/or partner has to sign in again. Needs the typed phrase. */
  async forceLogoutAll(dto: ForceLogoutAllDto) {
    if (dto.confirm !== 'LOGOUT ALL') throw new BadRequestException('Confirmation required: send confirm="LOGOUT ALL".');
    const [c, k] = await Promise.all([
      dto.scope !== 'kitchens' ? this.prisma.refreshToken.updateMany({ where: { isRevoked: false }, data: { isRevoked: true } }) : { count: 0 },
      dto.scope !== 'customers' ? this.prisma.kitchenRefreshToken.updateMany({ where: { isRevoked: false }, data: { isRevoked: true } }) : { count: 0 },
    ]);
    return { ok: true, revokedCustomerSessions: c.count, revokedKitchenSessions: k.count };
  }
}
