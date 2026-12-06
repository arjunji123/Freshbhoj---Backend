import { sqlUtc } from '../../../common/utils/sql-time';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { PayoutsService } from '../../kitchen/portal/payouts/payouts.service';
import { getPlatformCommissionPercent, sumNetSql } from '../../../common/utils/commission';
import { revenueOf, revenueSql, tipSql } from '../../../common/utils/revenue';
import { CustomerWalletService } from '../../customer/wallet/wallet.service';
import { AdminAuditService } from '../audit/admin-audit.service';
import { addDaysYmd, AdminBadRequest, buildOrderBy, dateRangeFilter, istDayStart, istTodayYmd, paginate } from '../common';
import {
  ListAdminPayoutsQuery, ListAdminWithdrawalsQuery, ListCustomerTransactionsQuery, ListKitchenTransactionsQuery,
} from './admin-payments.dto';

export const TXN_SORT = ['createdAt', 'amountRs'];
export const PAYOUT_SORT = ['requestedAt', 'amount', 'status', 'paidAt'];
export const WITHDRAWAL_SORT = ['requestedAt', 'amountRs', 'status', 'paidAt'];

const WD_ALIAS: Record<string, string> = { PENDING: 'REQUESTED', APPROVED: 'PROCESSING', REJECTED: 'FAILED' };
const WD_LABEL: Record<string, string> = { REQUESTED: 'PENDING', PROCESSING: 'APPROVED', PAID: 'PAID', FAILED: 'REJECTED' };

/** Legacy services throw 400 for "already moved"; the admin API reports 409. */
async function as409<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof BadRequestException) throw new ConflictException(e.message);
    throw e;
  }
}

function amountWhere(q: { minAmount?: number; maxAmount?: number }, field: string) {
  if (q.minAmount != null && q.maxAmount != null && q.minAmount > q.maxAmount) {
    throw new BadRequestException('minAmount must be <= maxAmount');
  }
  if (q.minAmount == null && q.maxAmount == null) return undefined;
  return { [field]: { ...(q.minAmount != null && { gte: q.minAmount }), ...(q.maxAmount != null && { lte: q.maxAmount }) } };
}

interface DeliveredDayRow {
  d: string; orders: number; total: bigint; tip: bigint; discount: bigint; taxes: bigint; fees: bigint; items: bigint;
  tips_adj: bigint; base: bigint; net: bigint;
}

@Injectable()
export class AdminPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutsService,
    private readonly wallet: CustomerWalletService,
    private readonly audit: AdminAuditService,
  ) {}

  // ───────────────────────── CUSTOMER TRANSACTIONS ─────────────────────────

  private customerTxnWhere(q: ListCustomerTransactionsQuery): Prisma.CustomerWalletTransactionWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.type && { type: q.type }),
      ...(q.reason && { reason: q.reason as any }),
      ...(q.userId && { wallet: { userId: q.userId } }),
      ...(range && { createdAt: range }),
      ...amountWhere(q, 'amountRs'),
      ...(q.q && {
        OR: [
          { description: { contains: q.q, mode: 'insensitive' } },
          { referenceId: q.q },
          { wallet: { user: { fullName: { contains: q.q, mode: 'insensitive' } } } },
          { wallet: { user: { phone: { contains: q.q } } } },
        ],
      }),
    };
  }

  /**
   * balanceAfter is derived (no column): wallet's current balance minus the signed
   * sum of every later ledger entry of the same wallet.
   */
  private async balancesAfter(table: 'customer_wallet_transactions' | 'wallet_transactions', walletTable: 'customer_wallets' | 'kitchen_wallets', ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.prisma.$queryRawUnsafe<{ id: string; bal: number }[]>(
      `SELECT t.id, (w."balanceRs" - COALESCE(SUM(CASE WHEN t2.type::text = 'CREDIT' THEN t2."amountRs" ELSE -t2."amountRs" END), 0))::int AS bal
       FROM "${table}" t
       JOIN "${walletTable}" w ON w.id = t."walletId"
       LEFT JOIN "${table}" t2 ON t2."walletId" = t."walletId"
         AND (t2."createdAt" > t."createdAt" OR (t2."createdAt" = t."createdAt" AND t2.id > t.id))
       WHERE t.id = ANY($1::text[])
       GROUP BY t.id, w."balanceRs"`,
      ids,
    );
    return new Map(rows.map((r) => [r.id, Number(r.bal)]));
  }

  private async customerRows(q: ListCustomerTransactionsQuery, page: { skip?: number; take: number }) {
    const rows = await this.prisma.customerWalletTransaction.findMany({
      where: this.customerTxnWhere(q),
      orderBy: buildOrderBy(q, TXN_SORT),
      ...page,
      select: {
        id: true, type: true, reason: true, amountRs: true, description: true, referenceId: true, createdAt: true,
        wallet: { select: { balanceRs: true, user: { select: { id: true, fullName: true, phone: true } } } },
      },
    });
    const bal = await this.balancesAfter('customer_wallet_transactions', 'customer_wallets', rows.map((r) => r.id));
    return rows.map(({ wallet, ...r }) => ({
      ...r, user: wallet.user, currentWalletBalance: wallet.balanceRs, balanceAfter: bal.get(r.id) ?? null,
      reference: r.referenceId,
    }));
  }

  async customerTransactions(q: ListCustomerTransactionsQuery) {
    const page = Math.max(q.page ?? 1, 1);
    const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
    const [items, total] = await Promise.all([
      this.customerRows(q, { skip: (page - 1) * limit, take: limit }),
      this.prisma.customerWalletTransaction.count({ where: this.customerTxnWhere(q) }),
    ]);
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total } };
  }

  customerTransactionsCsv(q: ListCustomerTransactionsQuery, take: number) {
    return this.customerRows(q, { take });
  }

  // ───────────────────────── KITCHEN TRANSACTIONS ─────────────────────────

  private kitchenTxnWhere(q: ListKitchenTransactionsQuery): Prisma.WalletTransactionWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.type && { type: q.type }),
      ...(q.reason && { reason: q.reason as any }),
      ...(q.kitchenId && { wallet: { kitchenId: q.kitchenId } }),
      ...(range && { createdAt: range }),
      ...amountWhere(q, 'amountRs'),
      ...(q.q && {
        OR: [
          { description: { contains: q.q, mode: 'insensitive' } },
          { referenceId: q.q },
          { wallet: { kitchen: { name: { contains: q.q, mode: 'insensitive' } } } },
        ],
      }),
    };
  }

  private async kitchenRows(q: ListKitchenTransactionsQuery, page: { skip?: number; take: number }) {
    const rows = await this.prisma.walletTransaction.findMany({
      where: this.kitchenTxnWhere(q),
      orderBy: buildOrderBy(q, TXN_SORT),
      ...page,
      select: {
        id: true, type: true, reason: true, amountRs: true, description: true, referenceId: true, createdAt: true,
        wallet: { select: { balanceRs: true, kitchen: { select: { id: true, name: true } } } },
      },
    });
    const bal = await this.balancesAfter('wallet_transactions', 'kitchen_wallets', rows.map((r) => r.id));
    return rows.map(({ wallet, ...r }) => ({
      ...r, kitchen: wallet.kitchen, currentWalletBalance: wallet.balanceRs, balanceAfter: bal.get(r.id) ?? null,
      reference: r.referenceId,
    }));
  }

  async kitchenTransactions(q: ListKitchenTransactionsQuery) {
    const page = Math.max(q.page ?? 1, 1);
    const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
    const [items, total] = await Promise.all([
      this.kitchenRows(q, { skip: (page - 1) * limit, take: limit }),
      this.prisma.walletTransaction.count({ where: this.kitchenTxnWhere(q) }),
    ]);
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total } };
  }

  kitchenTransactionsCsv(q: ListKitchenTransactionsQuery, take: number) {
    return this.kitchenRows(q, { take });
  }

  // ───────────────────────── SUMMARY ─────────────────────────

  private resolveRange(from?: string, to?: string) {
    const toY = to ?? istTodayYmd();
    const fromY = from ?? addDaysYmd(toY, -29);
    if (fromY > toY) throw AdminBadRequest.invalidDateRange();
    const days = (Date.parse(toY) - Date.parse(fromY)) / 86_400_000 + 1;
    if (days > 366) throw new BadRequestException('Range cannot exceed 366 days');
    return { fromY, toY, gte: istDayStart(fromY), lt: istDayStart(addDaysYmd(toY, 1)), days };
  }

  async summary(from?: string, to?: string) {
    const r = this.resolveRange(from, to);
    const range = { gte: r.gte, lt: r.lt };
    // ONE scan of the delivered orders in range (grouped by IST day) feeds the totals, the commission figures, the
    // day series AND the COD block. This used to be four separate scans of the same rows.
    // Commission % per order: snapshot, else the kitchen override (joined once, not a per-row subquery), else platform value.
    const netExpr = Prisma.sql`FLOOR(GREATEST(o."itemsTotal" - o."discount", 0) * (100 - COALESCE(o."commissionPercent", k."commissionPercentOverride", ${getPlatformCommissionPercent()}::numeric)) / 100)`;

    const [
      rollup, gross, refunds, refundedOrders, custTopups, kitchenTopups, liabilities,
      kitchenLiab, payoutsPaid, payoutsPending, adBoost, adRefund, premium,
    ] = await Promise.all([
      this.prisma.$queryRaw<DeliveredDayRow[]>`
        SELECT to_char(((o."deliveredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d,
               COUNT(*)::int AS orders,
               COALESCE(SUM(o."totalAmount"), 0)::bigint AS total, COALESCE(SUM(o."tipAmount"), 0)::bigint AS tip,
               COALESCE(SUM(o."discount"), 0)::bigint AS discount, COALESCE(SUM(o."taxes"), 0)::bigint AS taxes,
               COALESCE(SUM(o."deliveryFee"), 0)::bigint AS fees, COALESCE(SUM(o."itemsTotal"), 0)::bigint AS items,
               COALESCE(SUM(${tipSql('o')}), 0)::bigint AS tips_adj,
               COALESCE(SUM(GREATEST(o."itemsTotal" - o."discount", 0)), 0)::bigint AS base,
               COALESCE(SUM(${netExpr}), 0)::bigint AS net
        FROM "orders" o LEFT JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE o."status" = 'DELIVERED'::"OrderStatus" AND o."deliveredAt" >= ${sqlUtc(r.gte)} AND o."deliveredAt" < ${sqlUtc(r.lt)}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.order.groupBy({
        by: ['paymentMethod'],
        where: { placedAt: range, status: { notIn: [OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED] } },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true },
      }),
      this.prisma.customerWalletTransaction.aggregate({
        where: { type: 'CREDIT', reason: 'REFUND', createdAt: range }, _count: { _all: true }, _sum: { amountRs: true },
      }),
      this.prisma.order.count({ where: { paymentStatus: 'REFUNDED', cancelledAt: range } }),
      this.prisma.customerWalletTransaction.aggregate({
        where: { type: 'CREDIT', reason: 'TOPUP', createdAt: range }, _count: { _all: true }, _sum: { amountRs: true },
      }),
      this.prisma.walletTransaction.aggregate({
        where: { type: 'CREDIT', reason: 'TOPUP', createdAt: range }, _count: { _all: true }, _sum: { amountRs: true },
      }),
      this.prisma.customerWallet.aggregate({ _sum: { balanceRs: true }, _count: { _all: true } }),
      this.prisma.kitchenWallet.aggregate({ _sum: { balanceRs: true } }),
      this.prisma.payout.aggregate({ where: { status: 'PAID', paidAt: range }, _count: { _all: true }, _sum: { amount: true } }),
      this.prisma.payout.aggregate({ where: { status: { in: ['REQUESTED', 'PROCESSING'] } }, _count: { _all: true }, _sum: { amount: true } }),
      this.prisma.walletTransaction.aggregate({ where: { type: 'DEBIT', reason: 'AD_BOOST', createdAt: range }, _sum: { amountRs: true } }),
      this.prisma.walletTransaction.aggregate({ where: { type: 'CREDIT', reason: 'AD_REFUND', createdAt: range }, _sum: { amountRs: true } }),
      this.prisma.walletTransaction.aggregate({ where: { type: 'DEBIT', reason: 'PREMIUM_PLAN', createdAt: range }, _count: { _all: true }, _sum: { amountRs: true } }),
    ]);
    const cod = await this.codSummary(range);

    const sum = (f: (x: DeliveredDayRow) => bigint | number) => rollup.reduce((a, x) => a + Number(f(x)), 0);
    const deliveredAgg = {
      _count: { _all: sum((x) => x.orders) },
      _sum: {
        totalAmount: sum((x) => x.total), tipAmount: sum((x) => x.tip), discount: sum((x) => x.discount),
        taxes: sum((x) => x.taxes), deliveryFee: sum((x) => x.fees), itemsTotal: sum((x) => x.items),
      },
    };
    const base = sum((x) => x.base);
    const net = sum((x) => x.net);
    const tipsRow = sum((x) => x.tips_adj);
    const commission = base - net;
    const byDay = new Map(rollup.map((s) => [s.d, s]));
    const timeseries: { date: string; orders: number; revenue: number; tips: number; commission: number }[] = [];
    for (let i = 0; i < r.days; i++) {
      const d = addDaysYmd(r.fromY, i);
      const s = byDay.get(d);
      const b = Number(s?.base ?? 0);
      timeseries.push({
        date: d, orders: s?.orders ?? 0, revenue: s ? Number(s.total) - Number(s.tip) : 0,
        tips: Number(s?.tips_adj ?? 0), commission: b - Number(s?.net ?? 0),
      });
    }
    const adGross = adBoost._sum.amountRs ?? 0;
    const adBack = adRefund._sum.amountRs ?? 0;
    return {
      range: { from: r.fromY, to: r.toY },
      commissionPercent: getPlatformCommissionPercent(),
      gmv: revenueOf(deliveredAgg._sum),
      tips: tipsRow,
      deliveredOrders: deliveredAgg._count._all,
      itemsSubtotal: deliveredAgg._sum.itemsTotal ?? 0,
      discountsGiven: deliveredAgg._sum.discount ?? 0,
      gstCollected: deliveredAgg._sum.taxes ?? 0,
      deliveryFees: deliveredAgg._sum.deliveryFee ?? 0,
      commissionBase: base,
      commissionEarned: commission,
      kitchenNetEarnings: net,
      grossOrderValueByPaymentMethod: gross.map((g) => ({
        paymentMethod: g.paymentMethod, orders: g._count._all, value: revenueOf(g._sum), tips: g._sum.tipAmount ?? 0,
      })),
      refunds: { amount: refunds._sum.amountRs ?? 0, walletRefunds: refunds._count._all, refundedOrders },
      walletTopups: {
        customer: { amount: custTopups._sum.amountRs ?? 0, count: custTopups._count._all },
        kitchen: { amount: kitchenTopups._sum.amountRs ?? 0, count: kitchenTopups._count._all },
      },
      walletLiabilities: {
        customerWallets: liabilities._sum.balanceRs ?? 0,
        customerWalletCount: liabilities._count._all,
        kitchenWallets: kitchenLiab._sum.balanceRs ?? 0,
        asOf: new Date(),
      },
      kitchenPayouts: {
        paid: { amount: payoutsPaid._sum.amount ?? 0, count: payoutsPaid._count._all },
        pending: { amount: payoutsPending._sum.amount ?? 0, count: payoutsPending._count._all, asOf: new Date() },
      },
      adRevenue: { gross: adGross, refunded: adBack, net: adGross - adBack },
      premiumRevenue: { amount: premium._sum.amountRs ?? 0, count: premium._count._all },
      cod,
      timeseries,
    };
  }

  /** COD cash is collected by the kitchen/rider; there is no settlement ledger, so "settled" is not derivable. */
  private async codSummary(range: { gte: Date; lt: Date }) {
    const rows = await this.prisma.$queryRaw<{ orders: number; collected: number; tips: number; base: bigint; net: bigint }[]>`
      SELECT COUNT(*)::int AS orders, COALESCE(SUM("totalAmount"),0)::int AS collected, COALESCE(SUM("tipAmount"),0)::int AS tips,
             COALESCE(SUM(GREATEST("itemsTotal" - "discount", 0)),0) AS base, ${sumNetSql('"orders"')} AS net
      FROM "orders"
      WHERE "status" = 'DELIVERED'::"OrderStatus" AND "paymentMethod" = 'COD'::"PaymentMethod"
        AND "deliveredAt" >= ${sqlUtc(range.gte)} AND "deliveredAt" < ${sqlUtc(range.lt)}`;
    const base = Number(rows[0]?.base ?? 0);
    const net = Number(rows[0]?.net ?? 0);
    return {
      orders: rows[0]?.orders ?? 0,
      /** Cash handed over by customers on delivery: includes the tip (`tips`), which is NOT revenue. */
      collected: rows[0]?.collected ?? 0,
      tips: rows[0]?.tips ?? 0,
      commissionDue: base - net,
      kitchenNet: net,
      settled: null as number | null,
      note: 'COD cash is collected on delivery; no COD settlement ledger exists, so settled amount is not derivable.',
    };
  }

  async cod(from?: string, to?: string) {
    const r = this.resolveRange(from, to);
    const range = { gte: r.gte, lt: r.lt };
    const [totals, byKitchen] = await Promise.all([
      this.codSummary(range),
      this.prisma.$queryRaw<{ kitchenId: string; name: string; orders: number; collected: number; tips: number; base: bigint; net: bigint }[]>`
        SELECT o."kitchenId", k."name", COUNT(*)::int AS orders, COALESCE(SUM(o."totalAmount"),0)::int AS collected, COALESCE(SUM(o."tipAmount"),0)::int AS tips,
               COALESCE(SUM(GREATEST(o."itemsTotal" - o."discount", 0)),0) AS base, ${sumNetSql('o')} AS net
        FROM "orders" o JOIN "kitchens" k ON k."id" = o."kitchenId"
        WHERE o."status" = 'DELIVERED'::"OrderStatus" AND o."paymentMethod" = 'COD'::"PaymentMethod"
          AND o."deliveredAt" >= ${sqlUtc(range.gte)} AND o."deliveredAt" < ${sqlUtc(range.lt)}
        GROUP BY o."kitchenId", k."name" ORDER BY collected DESC LIMIT 100`,
    ]);
    return {
      range: { from: r.fromY, to: r.toY },
      ...totals,
      byKitchen: byKitchen.map((k) => ({
        kitchenId: k.kitchenId, name: k.name, orders: k.orders, collected: k.collected, tips: k.tips,
        commissionDue: Number(k.base) - Number(k.net), kitchenNet: Number(k.net),
      })),
    };
  }

  // ───────────────────────── PAYOUTS ─────────────────────────

  private payoutWhere(q: ListAdminPayoutsQuery): Prisma.PayoutWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.status && { status: q.status as any }),
      ...(q.kitchenId && { account: { kitchen: { id: q.kitchenId } } }),
      ...(range && { requestedAt: range }),
      ...(q.q && {
        OR: [
          { transferRef: { contains: q.q, mode: 'insensitive' } },
          { account: { phone: { contains: q.q } } },
          { account: { ownerName: { contains: q.q, mode: 'insensitive' } } },
          { account: { kitchen: { name: { contains: q.q, mode: 'insensitive' } } } },
        ],
      }),
    };
  }

  private static readonly PAYOUT_SELECT = {
    id: true, amount: true, status: true, transferRef: true, failureReason: true,
    requestedAt: true, processedAt: true, paidAt: true,
    source: true, windowStart: true, windowEnd: true, batchOrderCount: true, batchGrossAmount: true, batchCommission: true, batchRefunds: true,
    account: { select: { id: true, phone: true, ownerName: true, kitchen: { select: { id: true, name: true } } } },
  } satisfies Prisma.PayoutSelect;

  private toPayoutRow(p: Prisma.PayoutGetPayload<{ select: typeof AdminPaymentsService.PAYOUT_SELECT }>) {
    const { account, ...rest } = p;
    return { ...rest, utr: p.transferRef, kitchen: account.kitchen, owner: { accountId: account.id, name: account.ownerName, phone: account.phone } };
  }

  listPayouts(q: ListAdminPayoutsQuery) {
    return paginate(
      this.prisma.payout,
      { where: this.payoutWhere(q), orderBy: buildOrderBy(q, PAYOUT_SORT, { field: 'requestedAt' }), select: AdminPaymentsService.PAYOUT_SELECT },
      q, (p) => this.toPayoutRow(p),
    );
  }

  async payoutsCsv(q: ListAdminPayoutsQuery, take: number) {
    const rows = await this.prisma.payout.findMany({
      where: this.payoutWhere(q), orderBy: buildOrderBy(q, PAYOUT_SORT, { field: 'requestedAt' }),
      select: AdminPaymentsService.PAYOUT_SELECT, take,
    });
    return rows.map((p) => this.toPayoutRow(p));
  }

  async payoutDetail(id: string) {
    const p = await this.prisma.payout.findUnique({
      where: { id },
      select: { ...AdminPaymentsService.PAYOUT_SELECT, bankAccountSnapshot: true, accountId: true },
    });
    if (!p) throw new NotFoundException('Payout not found');
    const kitchenId = p.account.kitchen?.id;
    const cutoff = p.requestedAt;
    const [orders, baseRow, otherPayouts] = kitchenId
      ? await Promise.all([
          this.prisma.order.findMany({
            where: { kitchenId, status: OrderStatus.DELIVERED, deliveredAt: { lte: cutoff } },
            orderBy: { deliveredAt: 'desc' }, take: 100,
            select: { id: true, orderNumber: true, itemsTotal: true, discount: true, taxes: true, deliveryFee: true, totalAmount: true, tipAmount: true, paymentMethod: true, deliveredAt: true },
          }),
          this.prisma.$queryRaw<{ base: bigint | null; net: bigint | null; orders: number }[]>`
            SELECT COALESCE(SUM(GREATEST("itemsTotal" - "discount", 0)), 0) AS base, ${sumNetSql('"orders"')} AS net, COUNT(*)::int AS orders FROM "orders"
            WHERE "kitchenId" = ${kitchenId} AND "status" = 'DELIVERED'::"OrderStatus" AND "deliveredAt" <= ${sqlUtc(cutoff)}`,
          this.prisma.payout.findMany({
            where: { accountId: p.accountId, id: { not: id } }, orderBy: { requestedAt: 'desc' }, take: 20,
            select: { id: true, amount: true, status: true, requestedAt: true, paidAt: true },
          }),
        ])
      : [[], [{ base: BigInt(0), orders: 0 }], []];
    const base = Number(baseRow[0]?.base ?? 0);
    const { accountId, ...row } = p;
    return {
      ...this.toPayoutRow(row),
      bankAccount: p.bankAccountSnapshot,
      earningsAtRequest: {
        deliveredOrders: baseRow[0]?.orders ?? 0, commissionBase: base,
        netEarnings: Number(baseRow[0]?.net ?? 0), commissionPercent: getPlatformCommissionPercent(),
      },
      orders: {
        note: 'Payouts are not linked to individual orders: these are the kitchen\'s most recent delivered orders up to the request time (max 100).',
        items: orders,
      },
      otherPayouts,
    };
  }

  private async requirePayoutStatus(id: string, allowed: string[], verb: string) {
    const p = await this.prisma.payout.findUnique({ where: { id }, select: { status: true } });
    if (!p) throw new NotFoundException('Payout not found');
    if (!allowed.includes(p.status)) throw new ConflictException(`Cannot ${verb} a payout that is ${p.status}`);
  }

  async processPayout(id: string) {
    await this.requirePayoutStatus(id, ['REQUESTED'], 'process');
    await as409(() => this.payouts.adminProcess(id));
    return this.payoutDetailLite(id);
  }

  async markPayoutPaid(id: string, utr: string) {
    await this.requirePayoutStatus(id, ['PROCESSING'], 'mark as paid');
    await as409(() => this.payouts.adminComplete(id, utr));
    return this.payoutDetailLite(id);
  }

  async rejectPayout(id: string, reason: string) {
    await this.requirePayoutStatus(id, ['REQUESTED', 'PROCESSING'], 'reject');
    await as409(() => this.payouts.adminFail(id, reason));
    return this.payoutDetailLite(id);
  }

  private async payoutDetailLite(id: string) {
    const p = await this.prisma.payout.findUniqueOrThrow({ where: { id }, select: AdminPaymentsService.PAYOUT_SELECT });
    return this.toPayoutRow(p);
  }

  // ───────────────────────── WITHDRAWALS ─────────────────────────

  private static readonly WD_SELECT = {
    id: true, amountRs: true, status: true, destination: true, failureReason: true,
    requestedAt: true, processedAt: true, paidAt: true,
    wallet: { select: { balanceRs: true, user: { select: { id: true, fullName: true, phone: true } } } },
  } satisfies Prisma.CustomerWalletWithdrawalSelect;

  private toWdRow(w: Prisma.CustomerWalletWithdrawalGetPayload<{ select: typeof AdminPaymentsService.WD_SELECT }>) {
    const { wallet, ...rest } = w;
    return { ...rest, statusLabel: WD_LABEL[w.status], user: wallet.user, walletBalance: wallet.balanceRs };
  }

  private wdWhere(q: ListAdminWithdrawalsQuery): Prisma.CustomerWalletWithdrawalWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    const status = q.status ? (WD_ALIAS[q.status] ?? q.status) : undefined;
    return {
      ...(status && { status: status as any }),
      ...(q.userId && { wallet: { userId: q.userId } }),
      ...(range && { requestedAt: range }),
      ...amountWhere(q, 'amountRs'),
      ...(q.q && {
        OR: [
          { wallet: { user: { fullName: { contains: q.q, mode: 'insensitive' } } } },
          { wallet: { user: { phone: { contains: q.q } } } },
        ],
      }),
    };
  }

  listWithdrawals(q: ListAdminWithdrawalsQuery) {
    return paginate(
      this.prisma.customerWalletWithdrawal,
      { where: this.wdWhere(q), orderBy: buildOrderBy(q, WITHDRAWAL_SORT, { field: 'requestedAt' }), select: AdminPaymentsService.WD_SELECT },
      q, (w) => this.toWdRow(w),
    );
  }

  async withdrawalsCsv(q: ListAdminWithdrawalsQuery, take: number) {
    const rows = await this.prisma.customerWalletWithdrawal.findMany({
      where: this.wdWhere(q), orderBy: buildOrderBy(q, WITHDRAWAL_SORT, { field: 'requestedAt' }),
      select: AdminPaymentsService.WD_SELECT, take,
    });
    return rows.map((w) => this.toWdRow(w));
  }

  async withdrawalDetail(id: string) {
    const w = await this.prisma.customerWalletWithdrawal.findUnique({ where: { id }, select: AdminPaymentsService.WD_SELECT });
    if (!w) throw new NotFoundException('Withdrawal not found');
    const [ledger, events] = await Promise.all([
      this.prisma.customerWalletTransaction.findMany({
        where: { referenceId: id }, orderBy: { createdAt: 'asc' },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { entityType: 'Withdrawal', entityId: id, action: { in: ['withdrawal.approved', 'withdrawal.paid', 'withdrawal.rejected'] } },
        orderBy: { createdAt: 'asc' }, select: { action: true, metadata: true, createdAt: true },
      }),
    ]);
    const paid = events.find((e) => e.action === 'withdrawal.paid');
    return {
      ...this.toWdRow(w),
      utr: (paid?.metadata as any)?.utr ?? null,
      walletTransactions: ledger,
      history: events.map((e) => ({ action: e.action, ...(e.metadata as object), at: e.createdAt })),
    };
  }

  private async requireWd(id: string) {
    const w = await this.prisma.customerWalletWithdrawal.findUnique({ where: { id }, select: { status: true } });
    if (!w) throw new NotFoundException('Withdrawal not found');
    return w;
  }

  async approveWithdrawal(id: string, note?: string) {
    const w = await this.requireWd(id);
    if (w.status !== 'REQUESTED') throw new ConflictException(`Cannot approve a withdrawal that is ${w.status}`);
    await as409(() => this.wallet.adminProcess(id));
    await this.audit.log({ action: 'withdrawal.approved', entityType: 'Withdrawal', entityId: id, summary: 'Withdrawal approved', metadata: { note } });
    return this.withdrawalDetail(id);
  }

  async markWithdrawalPaid(id: string, utr: string, note?: string) {
    const w = await this.requireWd(id);
    if (w.status !== 'PROCESSING') throw new ConflictException(`Cannot mark a withdrawal paid that is ${w.status} (approve it first)`);
    await as409(() => this.wallet.adminComplete(id));
    await this.audit.log({ action: 'withdrawal.paid', entityType: 'Withdrawal', entityId: id, summary: `Withdrawal paid, UTR ${utr}`, metadata: { utr, note } });
    return this.withdrawalDetail(id);
  }

  async rejectWithdrawal(id: string, reason: string) {
    const w = await this.requireWd(id);
    if (w.status !== 'REQUESTED' && w.status !== 'PROCESSING') {
      throw new ConflictException(`Cannot reject a withdrawal that is ${w.status}`);
    }
    // adminFail claims the status and credits the wallet REFUND in one DB transaction.
    await as409(() => this.wallet.adminFail(id, reason));
    await this.audit.log({ action: 'withdrawal.rejected', entityType: 'Withdrawal', entityId: id, summary: 'Withdrawal rejected, amount returned to wallet', metadata: { reason } });
    return this.withdrawalDetail(id);
  }
}
