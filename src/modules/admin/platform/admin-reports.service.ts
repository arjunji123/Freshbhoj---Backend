import { sqlUtc } from '../../../common/utils/sql-time';
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { sumNetSql } from '../../../common/utils/commission';
import { revenueSql, tipSql } from '../../../common/utils/revenue';
import { AdminBadRequest, CSV_MAX_ROWS, CsvColumn, addDaysYmd, istDayStart, istTodayYmd } from '../common';

export const REPORT_TYPES = [
  'sales', 'orders-by-status', 'commission', 'refunds', 'payouts', 'signups', 'top-kitchens', 'top-dishes',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const MAX_RANGE_DAYS = 366;
const JSON_ROW_CAP = 1000;
const REVENUE = Prisma.sql`o."status" NOT IN ('PENDING_PAYMENT','CANCELLED')`;
const n = (v: unknown) => Number(v ?? 0);
const IST_DAY = (col: string) => Prisma.sql`to_char(((${Prisma.raw(col)} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`;

export interface ReportDef {
  title: string;
  columns: (CsvColumn<any> & { key: string })[];
}
const col = (header: string, key: string): CsvColumn<any> & { key: string } => ({ header, key, value: (r) => r[key] });

export const REPORT_DEFS: Record<ReportType, ReportDef> = {
  sales: { title: 'Sales / GMV by day (GMV excludes tips)', columns: [col('Date', 'date'), col('Orders', 'orders'), col('GMV (Rs)', 'gmv'), col('Tips (pass-through to kitchens) (Rs)', 'tips'), col('Items subtotal (Rs)', 'itemsTotal'), col('Discounts (Rs)', 'discount'), col('GST (Rs)', 'taxes'), col('Delivery fees (Rs)', 'deliveryFee')] },
  'orders-by-status': { title: 'Orders by status', columns: [col('Status', 'status'), col('Orders', 'orders'), col('Value (Rs)', 'value'), col('Tips (Rs)', 'tips')] },
  commission: { title: 'Commission by kitchen (delivered orders)', columns: [col('Kitchen', 'kitchen'), col('City', 'city'), col('Delivered orders', 'orders'), col('Commission base (Rs)', 'base'), col('Commission earned (Rs)', 'commission'), col('Kitchen net (Rs)', 'kitchenNet')] },
  refunds: { title: 'Wallet refunds', columns: [col('Date', 'date'), col('Order', 'orderNumber'), col('Kitchen', 'kitchen'), col('Amount (Rs)', 'amount'), col('Note', 'note')] },
  payouts: { title: 'Kitchen payouts', columns: [col('Requested', 'requestedAt'), col('Kitchen', 'kitchen'), col('City', 'city'), col('Status', 'status'), col('Amount (Rs)', 'amount'), col('Paid at', 'paidAt'), col('Reference', 'transferRef')] },
  signups: { title: 'New users and kitchens by day', columns: [col('Date', 'date'), col('New users', 'users'), col('New kitchens', 'kitchens')] },
  'top-kitchens': { title: 'Top kitchens by GMV', columns: [col('Kitchen', 'kitchen'), col('City', 'city'), col('Orders', 'orders'), col('GMV (Rs)', 'gmv'), col('Tips (Rs)', 'tips')] },
  'top-dishes': { title: 'Top dishes by revenue', columns: [col('Dish', 'dish'), col('Kitchen', 'kitchen'), col('Units sold', 'units'), col('Revenue (Rs)', 'revenue')] },
};

export interface ReportFilter { fromY: string; toY: string; gte: Date; lt: Date; days: number; city: string | null }

@Injectable()
export class AdminReportsService {
  constructor(private readonly prisma: PrismaService) {}

  resolve(from?: string, to?: string, city?: string): ReportFilter {
    const toY = to ?? istTodayYmd();
    const fromY = from ?? addDaysYmd(toY, -29);
    if (fromY > toY) throw AdminBadRequest.invalidDateRange();
    const days = (Date.parse(toY) - Date.parse(fromY)) / 86_400_000 + 1;
    if (days > MAX_RANGE_DAYS) throw new BadRequestException(`Range cannot exceed ${MAX_RANGE_DAYS} days`);
    return { fromY, toY, gte: istDayStart(fromY), lt: istDayStart(addDaysYmd(toY, 1)), days, city: city?.trim() || null };
  }

  /** SQL: kitchen-city filter (case-insensitive). `k` must be the kitchens alias. */
  private cityIs(f: ReportFilter, alias = 'k') {
    return f.city ? Prisma.sql`AND lower(${Prisma.raw(alias)}."city") = lower(${f.city})` : Prisma.empty;
  }

  async cities(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ city: string }[]>`SELECT DISTINCT "city" FROM "kitchens" WHERE "city" IS NOT NULL AND "city" <> '' ORDER BY 1 LIMIT 200`;
    return rows.map((r) => r.city);
  }

  async rows(type: ReportType, f: ReportFilter, limit: number): Promise<any[]> {
    const lim = Math.max(1, Math.min(limit, CSV_MAX_ROWS));
    const city = this.cityIs(f);
    switch (type) {
      case 'sales': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT ${IST_DAY('o."createdAt"')} AS date, COUNT(*)::int AS orders, COALESCE(SUM(${revenueSql('o')}),0)::bigint AS gmv,
                 COALESCE(SUM(${tipSql('o')}),0)::bigint AS tips, COALESCE(SUM(o."itemsTotal"),0)::bigint AS "itemsTotal", COALESCE(SUM(o."discount"),0)::bigint AS discount,
                 COALESCE(SUM(o."taxes"),0)::bigint AS taxes, COALESCE(SUM(o."deliveryFee"),0)::bigint AS "deliveryFee"
          FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE ${REVENUE} AND o."createdAt" >= ${sqlUtc(f.gte)} AND o."createdAt" < ${sqlUtc(f.lt)} ${city}
          GROUP BY 1 ORDER BY 1 LIMIT ${lim}`;
        return r.map((x) => ({ ...x, gmv: n(x.gmv), tips: n(x.tips), itemsTotal: n(x.itemsTotal), discount: n(x.discount), taxes: n(x.taxes), deliveryFee: n(x.deliveryFee) }));
      }
      case 'orders-by-status': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT o."status"::text AS status, COUNT(*)::int AS orders, COALESCE(SUM(${revenueSql('o')}),0)::bigint AS value, COALESCE(SUM(${tipSql('o')}),0)::bigint AS tips
          FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE o."createdAt" >= ${sqlUtc(f.gte)} AND o."createdAt" < ${sqlUtc(f.lt)} ${city}
          GROUP BY 1 ORDER BY orders DESC LIMIT ${lim}`;
        return r.map((x) => ({ ...x, value: n(x.value), tips: n(x.tips) }));
      }
      case 'commission': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT k."name" AS kitchen, k."city" AS city, COUNT(*)::int AS orders,
                 COALESCE(SUM(GREATEST(o."itemsTotal" - o."discount", 0)),0)::bigint AS base, ${sumNetSql('o')}::bigint AS net
          FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE o."status" = 'DELIVERED'::"OrderStatus" AND o."deliveredAt" >= ${sqlUtc(f.gte)} AND o."deliveredAt" < ${sqlUtc(f.lt)} ${city}
          GROUP BY k."id", k."name", k."city" ORDER BY base DESC LIMIT ${lim}`;
        return r.map((x) => ({ kitchen: x.kitchen, city: x.city, orders: x.orders, base: n(x.base), commission: n(x.base) - n(x.net), kitchenNet: n(x.net) }));
      }
      case 'refunds': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT t."createdAt" AS at, o."orderNumber" AS "orderNumber", k."name" AS kitchen, t."amountRs" AS amount, t."description" AS note
          FROM "customer_wallet_transactions" t
          JOIN "orders" o ON o."id" = t."referenceId" JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE t."type" = 'CREDIT' AND t."reason" = 'REFUND' AND t."createdAt" >= ${sqlUtc(f.gte)} AND t."createdAt" < ${sqlUtc(f.lt)} ${city}
          ORDER BY t."createdAt" DESC LIMIT ${lim}`;
        return r.map((x) => ({ date: new Date(x.at).toISOString().slice(0, 10), orderNumber: x.orderNumber, kitchen: x.kitchen, amount: n(x.amount), note: x.note }));
      }
      case 'payouts': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT p."requestedAt", p."status"::text AS status, p."amount", p."paidAt", p."transferRef", k."name" AS kitchen, k."city" AS city
          FROM "payouts" p JOIN "kitchens" k ON k."accountId" = p."accountId"
          WHERE p."requestedAt" >= ${sqlUtc(f.gte)} AND p."requestedAt" < ${sqlUtc(f.lt)} ${city}
          ORDER BY p."requestedAt" DESC LIMIT ${lim}`;
        return r.map((x) => ({ requestedAt: x.requestedAt, kitchen: x.kitchen, city: x.city, status: x.status, amount: n(x.amount), paidAt: x.paidAt, transferRef: x.transferRef }));
      }
      case 'signups': {
        // Users have no city of their own, so the city filter applies to kitchens only.
        const [u, k] = await Promise.all([
          this.prisma.$queryRaw<any[]>`SELECT ${IST_DAY('"createdAt"')} AS date, COUNT(*)::int AS c FROM "users" WHERE "createdAt" >= ${sqlUtc(f.gte)} AND "createdAt" < ${sqlUtc(f.lt)} GROUP BY 1`,
          this.prisma.$queryRaw<any[]>`SELECT ${IST_DAY('k."createdAt"')} AS date, COUNT(*)::int AS c FROM "kitchens" k WHERE k."createdAt" >= ${sqlUtc(f.gte)} AND k."createdAt" < ${sqlUtc(f.lt)} ${city} GROUP BY 1`,
        ]);
        const um = new Map(u.map((x) => [x.date, x.c]));
        const km = new Map(k.map((x) => [x.date, x.c]));
        const out: any[] = [];
        for (let i = 0; i < f.days; i++) {
          const d = addDaysYmd(f.fromY, i);
          out.push({ date: d, users: um.get(d) ?? 0, kitchens: km.get(d) ?? 0 });
        }
        return out.slice(0, lim);
      }
      case 'top-kitchens': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT k."name" AS kitchen, k."city" AS city, COUNT(*)::int AS orders, COALESCE(SUM(${revenueSql('o')}),0)::bigint AS gmv, COALESCE(SUM(${tipSql('o')}),0)::bigint AS tips
          FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE ${REVENUE} AND o."createdAt" >= ${sqlUtc(f.gte)} AND o."createdAt" < ${sqlUtc(f.lt)} ${city}
          GROUP BY k."id", k."name", k."city" ORDER BY gmv DESC, orders DESC LIMIT ${lim}`;
        return r.map((x) => ({ ...x, gmv: n(x.gmv), tips: n(x.tips) }));
      }
      case 'top-dishes': {
        const r = await this.prisma.$queryRaw<any[]>`
          SELECT oi."name" AS dish, k."name" AS kitchen, COALESCE(SUM(oi."quantity"),0)::bigint AS units, COALESCE(SUM(oi."lineTotal"),0)::bigint AS revenue
          FROM "order_items" oi JOIN "orders" o ON o."id" = oi."orderId" JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE ${REVENUE} AND o."createdAt" >= ${sqlUtc(f.gte)} AND o."createdAt" < ${sqlUtc(f.lt)} ${city}
          GROUP BY oi."name", k."id", k."name" ORDER BY revenue DESC, units DESC LIMIT ${lim}`;
        return r.map((x) => ({ ...x, units: n(x.units), revenue: n(x.revenue) }));
      }
    }
  }

  async report(type: ReportType, f: ReportFilter) {
    const items = await this.rows(type, f, JSON_ROW_CAP + 1);
    const truncated = items.length > JSON_ROW_CAP;
    const rows = truncated ? items.slice(0, JSON_ROW_CAP) : items;
    return {
      type, title: REPORT_DEFS[type].title,
      range: { from: f.fromY, to: f.toY }, city: f.city,
      columns: REPORT_DEFS[type].columns.map((c) => ({ header: c.header, key: c.key })),
      items: rows,
      meta: { page: 1, limit: JSON_ROW_CAP, total: rows.length, totalPages: 1, hasNextPage: false, truncated, csvRowCap: CSV_MAX_ROWS },
    };
  }

  /** All headline numbers for the page in one round trip. */
  async summary(f: ReportFilter) {
    const city = this.cityIs(f);
    const [sales, byStatus, commission, refunds, owed, payouts, users, kitchens, topK, topD] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT COUNT(*)::int AS orders, COALESCE(SUM(${revenueSql('o')}),0)::bigint AS gmv, COALESCE(SUM(${tipSql('o')}),0)::bigint AS tips FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE ${REVENUE} AND o."createdAt" >= ${sqlUtc(f.gte)} AND o."createdAt" < ${sqlUtc(f.lt)} ${city}`,
      this.rows('orders-by-status', f, 20),
      this.prisma.$queryRaw<any[]>`
        SELECT COUNT(*)::int AS orders, COALESCE(SUM(GREATEST(o."itemsTotal" - o."discount", 0)),0)::bigint AS base, ${sumNetSql('o')}::bigint AS net
        FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE o."status" = 'DELIVERED'::"OrderStatus" AND o."deliveredAt" >= ${sqlUtc(f.gte)} AND o."deliveredAt" < ${sqlUtc(f.lt)} ${city}`,
      this.prisma.$queryRaw<any[]>`
        SELECT COUNT(*)::int AS c, COALESCE(SUM(t."amountRs"),0)::bigint AS rs FROM "customer_wallet_transactions" t
        JOIN "orders" o ON o."id" = t."referenceId" JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE t."type" = 'CREDIT' AND t."reason" = 'REFUND' AND t."createdAt" >= ${sqlUtc(f.gte)} AND t."createdAt" < ${sqlUtc(f.lt)} ${city}`,
      this.prisma.$queryRaw<any[]>`
        SELECT COUNT(*)::int AS c, COALESCE(SUM((a."metadata"->>'amount')::int),0)::bigint AS rs FROM "admin_audit_logs" a
        JOIN "orders" o ON o."id" = a."entityId" JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE a."action" = 'order.refund.owed' AND a."createdAt" >= ${sqlUtc(f.gte)} AND a."createdAt" < ${sqlUtc(f.lt)} ${city}`,
      this.prisma.$queryRaw<any[]>`
        SELECT COALESCE(SUM(p."amount") FILTER (WHERE p."status" = 'PAID' AND p."paidAt" >= ${sqlUtc(f.gte)} AND p."paidAt" < ${sqlUtc(f.lt)}),0)::bigint AS paid,
               COALESCE(SUM(p."amount") FILTER (WHERE p."status" IN ('REQUESTED','PROCESSING')),0)::bigint AS pending,
               COUNT(*) FILTER (WHERE p."status" IN ('REQUESTED','PROCESSING'))::int AS pending_count
        FROM "payouts" p JOIN "kitchens" k ON k."accountId" = p."accountId" WHERE true ${city}`,
      this.prisma.$queryRaw<any[]>`SELECT COUNT(*)::int AS c FROM "users" WHERE "createdAt" >= ${sqlUtc(f.gte)} AND "createdAt" < ${sqlUtc(f.lt)}`,
      this.prisma.$queryRaw<any[]>`SELECT COUNT(*)::int AS c FROM "kitchens" k WHERE k."createdAt" >= ${sqlUtc(f.gte)} AND k."createdAt" < ${sqlUtc(f.lt)} ${city}`,
      this.rows('top-kitchens', f, 5),
      this.rows('top-dishes', f, 5),
    ]);
    const base = n(commission[0].base);
    return {
      range: { from: f.fromY, to: f.toY }, city: f.city,
      sales: { orders: sales[0].orders, gmv: n(sales[0].gmv), tips: n(sales[0].tips) },
      ordersByStatus: byStatus,
      commission: { deliveredOrders: commission[0].orders, base, earned: base - n(commission[0].net), kitchenNet: n(commission[0].net) },
      refunds: { walletCount: refunds[0].c, walletAmount: n(refunds[0].rs), owedCount: owed[0].c, owedAmount: n(owed[0].rs) },
      payouts: { paid: n(payouts[0].paid), pending: n(payouts[0].pending), pendingCount: payouts[0].pending_count },
      newUsers: users[0].c, newKitchens: kitchens[0].c,
      topKitchens: topK, topDishes: topD,
      notes: ['New users are not city-filtered (users have no city); pending payouts are as of now, not by range'],
    };
  }
}
