import { sqlUtc } from '../../../common/utils/sql-time';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { AdminBadRequest, CSV_MAX_ROWS, dateRangeFilter } from '../common';
import { LEDGER_SORT, ListLedgerQuery } from './admin-ledger.dto';

/** One read model over customer wallet, FreshBhoj Coins and kitchen wallet transactions. */
@Injectable()
export class AdminLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  private readonly source = Prisma.sql`(
    SELECT 'CUSTOMER_WALLET'::text AS "source", t."id", t."createdAt", t."type"::text AS "type", t."reason"::text AS "reason", t."amountRs"::int AS "amount", 'INR'::text AS "unit",
           t."description", t."note", u."id" AS "subjectId", u."fullName" AS "subjectName", u."phone" AS "phone", 'user'::text AS "subjectKind", t."referenceId"
    FROM "customer_wallet_transactions" t JOIN "customer_wallets" w ON w."id" = t."walletId" JOIN "users" u ON u."id" = w."userId"
    UNION ALL
    SELECT 'COINS'::text, c."id", c."createdAt", CASE WHEN c."amount" >= 0 THEN 'CREDIT' ELSE 'DEBIT' END, c."reason"::text, ABS(c."amount")::int, 'COINS'::text,
           NULL::text, c."note", u."id", u."fullName", u."phone", 'user'::text, NULL::text
    FROM "coin_transactions" c JOIN "users" u ON u."id" = c."userId"
    UNION ALL
    SELECT 'KITCHEN_WALLET'::text, t."id", t."createdAt", t."type"::text, t."reason"::text, t."amountRs"::int, 'INR'::text,
           t."description", NULL::text, k."id", k."name", NULL::text, 'kitchen'::text, t."referenceId"
    FROM "wallet_transactions" t JOIN "kitchen_wallets" w ON w."id" = t."walletId" JOIN "kitchens" k ON k."id" = w."kitchenId"
  ) l`;

  private where(q: ListLedgerQuery): Prisma.Sql {
    const range = dateRangeFilter(q.from, q.to);
    const c: Prisma.Sql[] = [];
    if (q.source) c.push(Prisma.sql`l."source" = ${q.source}`);
    if (q.type) c.push(Prisma.sql`l."type" = ${q.type}`);
    if (q.reason) c.push(Prisma.sql`l."reason" = ${q.reason}`);
    if (q.userId) c.push(Prisma.sql`l."subjectKind" = 'user' AND l."subjectId" = ${q.userId}`);
    if (q.kitchenId) c.push(Prisma.sql`l."subjectKind" = 'kitchen' AND l."subjectId" = ${q.kitchenId}`);
    if (q.amountMin !== undefined) c.push(Prisma.sql`l."amount" >= ${q.amountMin}`);
    if (q.amountMax !== undefined) c.push(Prisma.sql`l."amount" <= ${q.amountMax}`);
    if (range?.gte) c.push(Prisma.sql`l."createdAt" >= ${sqlUtc(range.gte)}`);
    if (range?.lt) c.push(Prisma.sql`l."createdAt" < ${sqlUtc(range.lt)}`);
    const t = q.q?.trim();
    if (t) {
      const like = `%${t.replace(/[%_\\]/g, '\\$&')}%`;
      c.push(Prisma.sql`(l."description" ILIKE ${like} OR l."note" ILIKE ${like} OR l."subjectName" ILIKE ${like})`);
    }
    return c.length ? Prisma.sql` WHERE ${Prisma.join(c, ' AND ')}` : Prisma.empty;
  }

  async list(q: ListLedgerQuery, csv = false) {
    if (q.sort && !LEDGER_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, LEDGER_SORT);
    if (q.amountMin !== undefined && q.amountMax !== undefined && q.amountMin > q.amountMax) throw AdminBadRequest.invalidField('amountMin', 'must not exceed amountMax');
    const where = this.where(q);
    const page = q.page ?? 1;
    const limit = csv ? CSV_MAX_ROWS : q.limit ?? 20;
    const col = Prisma.raw(`l."${q.sort ?? 'createdAt'}"`);
    const dir = Prisma.raw(q.order === 'asc' ? 'ASC' : 'DESC');
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT l.* FROM ${this.source}${where} ORDER BY ${col} ${dir}, l."id" ASC LIMIT ${limit} OFFSET ${csv ? 0 : (page - 1) * limit}`),
      csv ? Promise.resolve([{ n: 0 }]) : this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM ${this.source}${where}`),
    ]);
    const items = rows.map((r) => ({
      id: r.id, source: r.source, type: r.type, reason: r.reason, amount: r.amount, unit: r.unit, description: r.description, note: r.note,
      subject: { kind: r.subjectKind, id: r.subjectId, name: r.subjectName ?? null },
      referenceId: r.referenceId, createdAt: r.createdAt,
    }));
    return csv ? { items } : { items, meta: buildPageMeta(page, limit, count[0].n) };
  }
}
