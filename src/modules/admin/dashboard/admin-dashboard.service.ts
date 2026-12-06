import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { getPlatformCommissionPercent, sumNetSql } from '../../../common/utils/commission';
import { revenueSql, tipSql } from '../../../common/utils/revenue';
import { DashRange, TimeseriesMetric, TopBy } from './dashboard.dto';

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const CACHE_TTL_MS = 15_000;
const STUCK_ORDER_MINUTES = 30;
/** Orders that actually reached the kitchen pipeline (an unpaid cart is not an order yet). */
const NOT_PENDING = Prisma.sql`"status" <> 'PENDING_PAYMENT'`;
/** Revenue-bearing orders. */
const REVENUE = Prisma.sql`"status" NOT IN ('PENDING_PAYMENT','CANCELLED')`;

const n = (v: unknown) => (v == null ? 0 : Number(v));
/** UTC literal for `timestamp` (no tz) columns that store UTC instants. */
const ts = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp`;
/** IST calendar day of a UTC `timestamp` column. */
const istDay = (col: string) => Prisma.raw(`((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date`);

export interface Window {
  range: DashRange;
  days: number;
  start: Date; // inclusive, real instant of 00:00 IST
  end: Date; // exclusive, 00:00 IST of the day after today
  prevStart: Date;
  prevEnd: Date;
}

/** Window of IST calendar days ending with (and including) today. */
export function buildWindow(range: DashRange, now = new Date()): Window {
  const days = range === 'today' ? 1 : range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const todayStartUtcMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - IST_OFFSET_MS;
  const end = new Date(todayStartUtcMs + DAY_MS);
  const start = new Date(end.getTime() - days * DAY_MS);
  return { range, days, start, end, prevStart: new Date(start.getTime() - days * DAY_MS), prevEnd: start };
}

const ymd = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

function delta(current: number, previous: number) {
  return {
    current,
    previous,
    delta: current - previous,
    deltaPct: previous === 0 ? null : Math.round(((current - previous) / previous) * 1000) / 10,
  };
}

@Injectable()
export class AdminDashboardService {
  private cache = new Map<string, { at: number; value: unknown }>();

  constructor(private readonly prisma: PrismaService) {}

  private async cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as T;
    const value = await fn();
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
    return value;
  }

  // ── Overview ────────────────────────────────────────────────────────────
  overview(range: DashRange) {
    return this.cached(`overview:${range}:${ymd(new Date())}`, () => this.computeOverview(range));
  }

  private async period(start: Date, end: Date) {
    const [orders, delivered, users, activeUsers, kitchens, topups, refunds] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT
          count(*) FILTER (WHERE ${NOT_PENDING})::bigint AS orders,
          count(*) FILTER (WHERE ${REVENUE})::bigint AS revenue_orders,
          COALESCE(sum(${revenueSql()}) FILTER (WHERE ${REVENUE}), 0)::bigint AS gmv,
          COALESCE(sum(${tipSql()}) FILTER (WHERE ${REVENUE}), 0)::bigint AS tips,
          count(*) FILTER (WHERE "status" = 'CANCELLED')::bigint AS cancelled
        FROM "orders" WHERE "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)}`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::bigint AS delivered,
          COALESCE(sum(GREATEST("itemsTotal" - "discount", 0)), 0)::bigint AS base, ${sumNetSql('"orders"')}::bigint AS net
        FROM "orders" WHERE "status" = 'DELIVERED' AND "deliveredAt" >= ${ts(start)} AND "deliveredAt" < ${ts(end)}`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::bigint AS c FROM "users" WHERE "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)}`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(DISTINCT "userId")::bigint AS c FROM "orders"
        WHERE ${NOT_PENDING} AND "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)}`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::bigint AS c FROM "kitchens" WHERE "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)}`,
      this.prisma.$queryRaw<any[]>`
        SELECT
          (SELECT COALESCE(sum("amountRs"),0) FROM "wallet_transactions"
            WHERE "reason" = 'TOPUP' AND "type" = 'CREDIT' AND "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)})
        + (SELECT COALESCE(sum("amountRs"),0) FROM "customer_wallet_transactions"
            WHERE "reason" = 'TOPUP' AND "type" = 'CREDIT' AND "createdAt" >= ${ts(start)} AND "createdAt" < ${ts(end)}) AS rs`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::bigint AS c, COALESCE(sum(${revenueSql()}),0)::bigint AS rs FROM "orders"
        WHERE "paymentStatus" = 'REFUNDED' AND "cancelledAt" >= ${ts(start)} AND "cancelledAt" < ${ts(end)}`,
    ]);
    const o = orders[0];
    const base = n(delivered[0].base);
    const gmv = n(o.gmv);
    const revenueOrders = n(o.revenue_orders);
    const orderCount = n(o.orders);
    return {
      gmvRs: gmv,
      tipsRs: n(o.tips),
      orders: orderCount,
      deliveredOrders: n(delivered[0].delivered),
      cancellationRatePct: orderCount ? Math.round((n(o.cancelled) / orderCount) * 1000) / 10 : 0,
      avgOrderValueRs: revenueOrders ? Math.round(gmv / revenueOrders) : 0,
      newUsers: n(users[0].c),
      activeUsers: n(activeUsers[0].c),
      newKitchens: n(kitchens[0].c),
      platformCommissionRs: base - n(delivered[0].net),
      walletTopupsRs: n(topups[0].rs),
      refundsRs: n(refunds[0].rs),
      refundedOrders: n(refunds[0].c),
    };
  }

  private async computeOverview(range: DashRange) {
    const w = buildWindow(range);
    const stuckBefore = new Date(Date.now() - STUCK_ORDER_MINUTES * 60_000);
    const [cur, prev, attention] = await Promise.all([
      this.period(w.start, w.end),
      this.period(w.prevStart, w.prevEnd),
      this.attention(stuckBefore),
    ]);
    const kpis: Record<string, ReturnType<typeof delta>> = {};
    for (const k of Object.keys(cur) as (keyof typeof cur)[]) kpis[k] = delta(cur[k], prev[k]);
    return {
      range,
      period: { from: ymd(w.start), to: ymd(new Date(w.end.getTime() - 1)), previousFrom: ymd(w.prevStart), previousTo: ymd(new Date(w.prevEnd.getTime() - 1)), days: w.days },
      commissionPercent: getPlatformCommissionPercent(),
      definitions: {
        orders: 'Orders created in the period, excluding unpaid PENDING_PAYMENT carts',
        gmvRs: 'Revenue (GMV) = items + delivery + taxes - discounts, i.e. totalAmount WITHOUT the tip, of orders not PENDING_PAYMENT/CANCELLED, by creation time',
        tipsRs: 'Tips (pass-through to kitchens): tipAmount of those orders, excluding fully refunded ones. Never part of revenue, GMV or commission',
        deliveredOrders: 'Orders DELIVERED with deliveredAt in the period',
        cancellationRatePct: 'CANCELLED / orders',
        activeUsers: 'Distinct customers who placed an order in the period',
        platformCommissionRs: 'Commission on (itemsTotal - discount) of orders delivered in the period (same rule as kitchen payouts)',
        walletTopupsRs: 'Customer + kitchen wallet TOPUP credits',
        refundsRs: 'Revenue (totalAmount without tip) of PAID orders cancelled and marked REFUNDED in the period',
      },
      kpis,
      attention,
    };
  }

  private async attention(stuckBefore: Date) {
    const [rows] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT
          (SELECT count(*) FROM "kitchen_accounts" WHERE "status" = 'UNDER_REVIEW')::int AS kitchens_review,
          (SELECT count(*) FROM "customer_wallet_withdrawals" WHERE "status" IN ('REQUESTED','PROCESSING'))::int AS withdrawals,
          (SELECT count(*) FROM "payouts" WHERE "status" IN ('REQUESTED','PROCESSING'))::int AS payouts,
          (SELECT count(*) FROM "bhojai_escalations" WHERE "status" = 'OPEN')::int AS escalations,
          (SELECT count(*) FROM "fssai_assistance_requests"
            WHERE "status" IN ('DOCUMENTS_SUBMITTED','APPLICATION_FILED','GOVT_REVIEW_IN_PROGRESS'))::int AS fssai,
          (SELECT count(*) FROM "orders"
            WHERE ("status" = 'PENDING_PAYMENT' AND "createdAt" < ${ts(stuckBefore)})
               OR ("status" = 'PLACED' AND COALESCE("placedAt","createdAt") < ${ts(stuckBefore)}))::int AS stuck,
          (SELECT count(*) FROM "reviews" WHERE "isHidden" = true)::int AS hidden_reviews`,
    ]);
    const r = rows[0];
    return {
      kitchensAwaitingReview: n(r.kitchens_review),
      pendingWithdrawals: n(r.withdrawals),
      pendingPayouts: n(r.payouts),
      openSupportEscalations: n(r.escalations),
      pendingFssaiRequests: n(r.fssai),
      ordersStuck: n(r.stuck),
      ordersStuckThresholdMinutes: STUCK_ORDER_MINUTES,
      reviewsHidden: n(r.hidden_reviews),
    };
  }

  // ── Timeseries ──────────────────────────────────────────────────────────
  timeseries(metric: TimeseriesMetric, range: DashRange) {
    return this.cached(`ts:${metric}:${range}:${ymd(new Date())}`, async () => {
      const w = buildWindow(range);
      let rows: { d: Date; v: unknown }[];
      if (metric === 'orders') {
        rows = await this.prisma.$queryRaw`
          SELECT ${istDay('"createdAt"')} AS d, count(*)::bigint AS v FROM "orders"
          WHERE ${NOT_PENDING} AND "createdAt" >= ${ts(w.start)} AND "createdAt" < ${ts(w.end)} GROUP BY 1`;
      } else if (metric === 'gmv') {
        rows = await this.prisma.$queryRaw`
          SELECT ${istDay('"createdAt"')} AS d, COALESCE(sum(${revenueSql()}),0)::bigint AS v FROM "orders"
          WHERE ${REVENUE} AND "createdAt" >= ${ts(w.start)} AND "createdAt" < ${ts(w.end)} GROUP BY 1`;
      } else if (metric === 'users') {
        rows = await this.prisma.$queryRaw`
          SELECT ${istDay('"createdAt"')} AS d, count(*)::bigint AS v FROM "users"
          WHERE "createdAt" >= ${ts(w.start)} AND "createdAt" < ${ts(w.end)} GROUP BY 1`;
      } else {
        // Commission = base - kitchen net, each order at its own frozen commission %.
        rows = await this.prisma.$queryRaw`
          SELECT ${istDay('"deliveredAt"')} AS d, (COALESCE(sum(GREATEST("itemsTotal" - "discount", 0)),0) - ${sumNetSql('"orders"')})::bigint AS v FROM "orders"
          WHERE "status" = 'DELIVERED' AND "deliveredAt" >= ${ts(w.start)} AND "deliveredAt" < ${ts(w.end)} GROUP BY 1`;
      }
      const map = new Map(rows.map((r) => [new Date(r.d).toISOString().slice(0, 10), n(r.v)]));
      const points: { date: string; value: number }[] = [];
      for (let i = 0; i < w.days; i++) {
        const date = ymd(new Date(w.start.getTime() + i * DAY_MS));
        const raw = map.get(date) ?? 0;
        points.push({ date, value: raw });
      }
      return { metric, range, unit: metric === 'gmv' || metric === 'commission' ? 'INR' : 'count', total: points.reduce((s, p) => s + p.value, 0), points };
    });
  }

  // ── Leaderboards ────────────────────────────────────────────────────────
  top(by: TopBy, range: DashRange, limit: number) {
    return this.cached(`top:${by}:${range}:${limit}:${ymd(new Date())}`, async () => {
      const w = buildWindow(range);
      const win = Prisma.sql`o."createdAt" >= ${ts(w.start)} AND o."createdAt" < ${ts(w.end)} AND o."status" NOT IN ('PENDING_PAYMENT','CANCELLED')`;
      let items: any[];
      if (by === 'kitchens') {
        const rows = await this.prisma.$queryRaw<any[]>`
          SELECT k."id", k."name", k."city", count(*)::bigint AS orders, COALESCE(sum(${revenueSql('o')}),0)::bigint AS gmv,
                 count(*) FILTER (WHERE o."status"='DELIVERED')::bigint AS delivered
          FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE ${win} GROUP BY k."id" ORDER BY gmv DESC, orders DESC LIMIT ${limit}`;
        items = rows.map((r) => ({ id: r.id, name: r.name, city: r.city, orders: n(r.orders), deliveredOrders: n(r.delivered), gmvRs: n(r.gmv) }));
      } else if (by === 'meals') {
        const rows = await this.prisma.$queryRaw<any[]>`
          SELECT oi."mealId" AS id, max(oi."name") AS name, max(k."name") AS kitchen, sum(oi."quantity")::bigint AS qty,
                 COALESCE(sum(oi."unitPrice" * oi."quantity"),0)::bigint AS revenue, count(DISTINCT o."id")::bigint AS orders
          FROM "order_items" oi JOIN "orders" o ON o."id" = oi."orderId" JOIN "kitchens" k ON k."id" = o."kitchenId"
          WHERE ${win} GROUP BY oi."mealId", oi."name" ORDER BY qty DESC, revenue DESC LIMIT ${limit}`;
        items = rows.map((r) => ({ mealId: r.id, name: r.name, kitchen: r.kitchen, quantity: n(r.qty), orders: n(r.orders), revenueRs: n(r.revenue) }));
      } else {
        const rows = await this.prisma.$queryRaw<any[]>`
          SELECT u."id", u."fullName", u."phone", u."city", count(*)::bigint AS orders, COALESCE(sum(${revenueSql('o')}),0)::bigint AS spend
          FROM "orders" o JOIN "users" u ON u."id" = o."userId"
          WHERE ${win} GROUP BY u."id" ORDER BY spend DESC, orders DESC LIMIT ${limit}`;
        items = rows.map((r) => ({ id: r.id, name: r.fullName, phone: r.phone, city: r.city, orders: n(r.orders), spendRs: n(r.spend) }));
      }
      return { by, range, limit, items };
    });
  }

  // ── Recent activity ─────────────────────────────────────────────────────
  async recent() {
    const [orders, signups, applications] = await Promise.all([
      this.prisma.order.findMany({
        where: { status: { not: 'PENDING_PAYMENT' } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true, orderNumber: true, status: true, totalAmount: true, tipAmount: true, paymentMethod: true, createdAt: true,
          user: { select: { id: true, fullName: true } }, kitchen: { select: { id: true, name: true } },
        },
      }),
      this.prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, fullName: true, phone: true, city: true, status: true, createdAt: true },
      }),
      this.prisma.kitchenAccount.findMany({
        where: { submittedAt: { not: null } },
        orderBy: { submittedAt: 'desc' },
        take: 10,
        select: {
          id: true, phone: true, ownerName: true, status: true, submittedAt: true,
          kitchen: { select: { id: true, name: true, city: true } },
        },
      }),
    ]);
    return {
      orders: orders.map((o) => ({ ...o, totalRs: o.totalAmount - o.tipAmount, tipRs: o.tipAmount, totalAmount: undefined, tipAmount: undefined })),
      signups,
      kitchenApplications: applications,
    };
  }

  // ── Breakdowns ──────────────────────────────────────────────────────────
  breakdowns(range: DashRange) {
    return this.cached(`bd:${range}:${ymd(new Date())}`, async () => {
      const w = buildWindow(range);
      const win = Prisma.sql`o."createdAt" >= ${ts(w.start)} AND o."createdAt" < ${ts(w.end)} AND o."status" <> 'PENDING_PAYMENT'`;
      const [status, method, city, slot, growth] = await Promise.all([
        this.prisma.$queryRaw<any[]>`SELECT o."status"::text AS k, count(*)::bigint AS c FROM "orders" o WHERE ${win} GROUP BY 1 ORDER BY c DESC`,
        this.prisma.$queryRaw<any[]>`SELECT o."paymentMethod"::text AS k, count(*)::bigint AS c, COALESCE(sum(${revenueSql('o')}),0)::bigint AS rs FROM "orders" o WHERE ${win} GROUP BY 1 ORDER BY c DESC`,
        this.prisma.$queryRaw<any[]>`SELECT k."city" AS k, count(*)::bigint AS c, COALESCE(sum(${revenueSql('o')}) FILTER (WHERE o."status" <> 'CANCELLED'),0)::bigint AS rs FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId" WHERE ${win} GROUP BY 1 ORDER BY c DESC`,
        this.prisma.$queryRaw<any[]>`
          SELECT s::text AS k, count(*)::bigint AS c FROM "orders" o
          JOIN "order_items" oi ON oi."orderId" = o."id" JOIN "meals" m ON m."id" = oi."mealId", unnest(m."slots") AS s
          WHERE ${win} GROUP BY 1 ORDER BY c DESC`,
        this.prisma.$queryRaw<any[]>`
          SELECT COALESCE(NULLIF(trim(u."city"),''),'Unknown') AS k, count(*)::bigint AS c FROM "users" u
          WHERE u."createdAt" >= ${ts(w.start)} AND u."createdAt" < ${ts(w.end)} GROUP BY 1 ORDER BY c DESC`,
      ]);
      return {
        range,
        ordersByStatus: status.map((r) => ({ status: r.k, count: n(r.c) })),
        ordersByPaymentMethod: method.map((r) => ({ method: r.k, count: n(r.c), amountRs: n(r.rs) })),
        ordersByCity: city.map((r) => ({ city: r.k, count: n(r.c), gmvRs: n(r.rs) })),
        orderItemsByMealSlot: slot.map((r) => ({ slot: r.k, items: n(r.c) })),
        userGrowthByCity: growth.map((r) => ({ city: r.k, newUsers: n(r.c) })),
        notes: { orderItemsByMealSlot: 'Counts order line items; a meal tagged with several slots counts in each' },
      };
    });
  }
}
