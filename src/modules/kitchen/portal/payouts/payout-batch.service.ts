import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PayoutStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { PayoutsService, commissionBaseToNet } from './payouts.service';

const IST_OFFSET_MS = 330 * 60_000;
const WEEK_MS = 7 * 24 * 3600_000;

/** Weekly payout window: [IST Monday 00:00, next IST Monday 00:00), as real UTC instants. */
export function istWeekWindow(at: Date): { start: Date; end: Date } {
  const ist = new Date(at.getTime() + IST_OFFSET_MS); // shifted so UTC getters read IST wall-clock
  const dow = (ist.getUTCDay() + 6) % 7; // Monday = 0
  const mondayIstMidnightShifted = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - dow);
  const start = new Date(mondayIstMidnightShifted - IST_OFFSET_MS);
  return { start, end: new Date(start.getTime() + WEEK_MS) };
}

/** The last fully elapsed window before `now`. */
export function lastCompletedWindow(now: Date = new Date()) {
  return istWeekWindow(new Date(istWeekWindow(now).start.getTime() - 1));
}

export interface BatchKitchenResult {
  accountId: string;
  kitchenId: string;
  orders: number;
  gross: number;
  refunds: number;
  commission: number;
  /** Customer tips included in `net` (no commission on them). */
  tips: number;
  net: number;
  amount: number;
  outcome: 'CREATED' | 'EXISTS' | 'NOTHING_DUE';
  payoutId?: string;
}

/**
 * Weekly payout batches - CALCULATION ONLY. Creates one REQUESTED payout per kitchen account per IST week
 * (unique on accountId+windowStart, so re-runs and concurrent runs are no-ops). No money moves: staff advance
 * the payout by hand (process -> mark paid) exactly like a kitchen-requested one.
 *
 * Per order (DELIVERED, delivered inside the window, payment settled = PAID, or COD/PENDING cash order):
 *   base     = max(0, itemsTotal - discount)                       (commission base, see commissionBaseToNet)
 *   refunded = base when paymentStatus=REFUNDED, else base * min(wallet refunds, total) / total (partial refunds)
 *   gross    = sum(base), refunds = sum(refunded), net = commissionBaseToNet(gross - refunds) + tips (tips are never commissioned)
 * The payout amount is capped at what the kitchen can still be paid (lifetime net - paid - in flight) so a batch
 * can never double-pay money a kitchen already requested by hand.
 */
@Injectable()
export class PayoutBatchService {
  private readonly logger = new Logger(PayoutBatchService.name);

  constructor(private readonly prisma: PrismaService, private readonly payouts: PayoutsService) {}

  /** `weekOf` = any instant/date inside the wanted week; default = last completed week. */
  async run(opts: { weekOf?: Date; dryRun?: boolean; now?: Date } = {}) {
    const now = opts.now ?? new Date();
    const win = opts.weekOf ? istWeekWindow(opts.weekOf) : lastCompletedWindow(now);
    if (win.end.getTime() > now.getTime()) {
      throw new BadRequestException('That week has not finished yet (IST). Batches only cover completed weeks.');
    }

    const rows = await this.prisma.$queryRaw<
      { kitchenId: string; accountId: string; orders: bigint; gross: bigint; refunds: bigint; tips: bigint }[]
    >(Prisma.sql`
      SELECT k."id" AS "kitchenId", k."accountId" AS "accountId", COUNT(*) AS orders,
             COALESCE(SUM(x.base), 0) AS gross, COALESCE(SUM(x.refunded), 0) AS refunds, COALESCE(SUM(x.tip), 0) AS tips
      FROM "orders" o
      JOIN "kitchens" k ON k."id" = o."kitchenId"
      CROSS JOIN LATERAL (
        SELECT GREATEST(o."itemsTotal" - o."discount", 0) AS base,
               CASE
                 WHEN o."paymentStatus" = 'REFUNDED' THEN GREATEST(o."itemsTotal" - o."discount", 0)
                 WHEN o."totalAmount" > 0 THEN FLOOR(
                   GREATEST(o."itemsTotal" - o."discount", 0)::numeric
                   * LEAST(COALESCE((SELECT SUM(t."amountRs") FROM "customer_wallet_transactions" t
                                     WHERE t."referenceId" = o."id" AND t."type" = 'CREDIT' AND t."reason" = 'REFUND'), 0), o."totalAmount")
                   / o."totalAmount")
                 ELSE 0 END AS refunded,
               -- tip passes 100% to the kitchen (no commission); refunded pro rata with the order
               CASE
                 WHEN o."paymentStatus" = 'REFUNDED' THEN 0
                 WHEN o."totalAmount" > 0 THEN o."tipAmount" - FLOOR(
                   o."tipAmount"::numeric
                   * LEAST(COALESCE((SELECT SUM(t."amountRs") FROM "customer_wallet_transactions" t
                                     WHERE t."referenceId" = o."id" AND t."type" = 'CREDIT' AND t."reason" = 'REFUND'), 0), o."totalAmount")
                   / o."totalAmount")
                 ELSE 0 END AS tip
      ) x
      -- timestamps are stored as UTC wall-clock (timestamp without tz): compare in UTC whatever the session timezone is
      WHERE o."status" = 'DELIVERED'
        AND k."isDemo" = false
        AND k."accountId" IS NOT NULL
        AND (o."paymentStatus" IN ('PAID', 'REFUNDED') OR (o."paymentMethod" = 'COD' AND o."paymentStatus" = 'PENDING'))
        AND COALESCE(o."deliveredAt", o."updatedAt") >= (${win.start.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND COALESCE(o."deliveredAt", o."updatedAt") < (${win.end.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      GROUP BY k."id", k."accountId"`);

    const results: BatchKitchenResult[] = [];
    for (const r of rows) {
      const gross = Number(r.gross);
      const refunds = Number(r.refunds);
      const tips = Number(r.tips);
      const netBase = commissionBaseToNet(Math.max(0, gross - refunds));
      const net = netBase + tips;
      const base: BatchKitchenResult = {
        accountId: r.accountId, kitchenId: r.kitchenId, orders: Number(r.orders), gross, refunds,
        commission: Math.max(0, gross - refunds) - netBase, tips, net, amount: 0, outcome: 'NOTHING_DUE',
      };
      if (opts.dryRun) {
        const exists = await this.prisma.payout.findUnique({ where: { accountId_windowStart: { accountId: r.accountId, windowStart: win.start } }, select: { id: true } });
        results.push({ ...base, amount: net, outcome: exists ? 'EXISTS' : net > 0 ? 'CREATED' : 'NOTHING_DUE' });
        continue;
      }
      results.push(await this.createOne(base, win));
    }
    this.logger.log(`Payout batch ${win.start.toISOString()}: ${results.filter((x) => x.outcome === 'CREATED').length} created, ${results.filter((x) => x.outcome === 'EXISTS').length} existing`);
    return {
      window: { start: win.start, end: win.end },
      dryRun: !!opts.dryRun,
      created: results.filter((x) => x.outcome === 'CREATED').length,
      existing: results.filter((x) => x.outcome === 'EXISTS').length,
      totalAmount: results.filter((x) => x.outcome === 'CREATED').reduce((s, x) => s + x.amount, 0),
      kitchens: results,
    };
  }

  private async createOne(base: BatchKitchenResult, win: { start: Date; end: Date }): Promise<BatchKitchenResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payout:' + base.accountId}))`;
      const existing = await tx.payout.findUnique({
        where: { accountId_windowStart: { accountId: base.accountId, windowStart: win.start } }, select: { id: true, amount: true },
      });
      if (existing) return { ...base, amount: existing.amount, outcome: 'EXISTS' as const, payoutId: existing.id };

      const { availableForPayout } = await this.payouts.computeEarnings(base.kitchenId, base.accountId, tx);
      const amount = Math.min(base.net, availableForPayout);
      if (amount <= 0) return { ...base, amount: 0, outcome: 'NOTHING_DUE' as const };

      const bank = await tx.kitchenBankAccount.findUnique({ where: { accountId: base.accountId } });
      const created = await tx.payout.create({
        data: {
          accountId: base.accountId,
          amount,
          status: PayoutStatus.REQUESTED,
          source: 'WEEKLY_BATCH',
          windowStart: win.start,
          windowEnd: win.end,
          batchOrderCount: base.orders,
          batchGrossAmount: base.gross,
          batchCommission: base.commission,
          batchRefunds: base.refunds,
          bankAccountSnapshot: (bank
            ? { accountHolderName: bank.accountHolderName, accountNumberLast4: bank.accountNumberLast4, ifsc: bank.ifsc, bankName: bank.bankName }
            : { missing: true }) as Prisma.InputJsonValue,
        },
      });
      return { ...base, amount, outcome: 'CREATED' as const, payoutId: created.id };
    });
  }
}
