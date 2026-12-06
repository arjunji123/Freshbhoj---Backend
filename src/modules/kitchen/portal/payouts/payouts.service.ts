import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationCategory, OrderStatus, Payout, PayoutStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paginate, toSkip } from '../../../../common/dto/pagination.dto';

import { commissionBaseToNet, sumNetSql } from '../../../../common/utils/commission';
export { commissionBaseToNet };

/**
 * COMMISSION BASE (single source of truth - change the rule here only):
 * commission is charged on an order's ITEM SUBTOTAL AFTER DISCOUNTS, i.e.
 * `max(0, itemsTotal - discount)`. GST (`taxes`) and `deliveryFee` are
 * excluded because they are not the kitchen's food revenue. The same rule
 * applies to every payment method (COD, UPI, wallet). The kitchen's net
 * earning for an order is `base - floor-rounded commission` (see
 * `commissionBaseToNet`).
 */

/** Caps how far back "Recent Transactions" reaches into each source before merging. */
const TRANSACTION_SOURCE_CAP = 200;

type MergedTransaction = {
  id: string;
  type: 'ORDER' | 'PAYOUT';
  amount: number;
  sign: 1 | -1;
  status: string;
  label: string;
  occurredAt: Date;
};

/**
 * Kitchen-partner payouts. Like `FssaiAssistanceRequest.paymentStatus`, this is
 * a placeholder for a real integration — `Payout.transferRef` is set by hand
 * via the ops tool below, no bank-transfer/payment-gateway API is ever called.
 */
@Injectable()
export class PayoutsService {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // PARTNER-FACING
  // ──────────────────────────────────────────────────────────────────────────

  async getSummary(accountId: string) {
    const kitchen = await this.requireKitchen(accountId);
    const { netEarnings, availableForPayout } = await this.computeEarnings(kitchen.id, accountId);

    const [lastPayout, bankAccount] = await Promise.all([
      this.prisma.payout.findFirst({ where: { accountId, status: PayoutStatus.PAID }, orderBy: { paidAt: 'desc' } }),
      this.prisma.kitchenBankAccount.findUnique({ where: { accountId } }),
    ]);

    return {
      totalEarnings: netEarnings,
      availableForPayout,
      lastPayout: lastPayout ? this.toPayoutDto(lastPayout) : null,
      // Deliberate scope reduction — no payout cadence/scheduling feature exists yet.
      nextScheduledAt: null,
      bankAccount: bankAccount ? this.maskBankAccount(bankAccount) : null,
    };
  }

  async request(accountId: string) {
    const kitchen = await this.requireKitchen(accountId);

    const bankAccount = await this.prisma.kitchenBankAccount.findUnique({ where: { accountId } });
    if (!bankAccount) {
      throw new BadRequestException('Add your bank details before requesting a payout');
    }

    // The balance check and the insert must be serialised per account — two
    // concurrent requests would otherwise both see the full balance available.
    const payout = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payout:' + accountId}))`;
      const { availableForPayout } = await this.computeEarnings(kitchen.id, accountId, tx);
      if (availableForPayout <= 0) {
        throw new BadRequestException('Nothing available to pay out right now');
      }
      return tx.payout.create({
        data: {
          accountId,
          amount: availableForPayout,
          status: PayoutStatus.REQUESTED,
          bankAccountSnapshot: {
            accountHolderName: bankAccount.accountHolderName,
            accountNumberLast4: bankAccount.accountNumberLast4,
            ifsc: bankAccount.ifsc,
            bankName: bankAccount.bankName,
          } as Prisma.InputJsonValue,
        },
      });
    });
    return this.toPayoutDto(payout);
  }

  /** "Recent Transactions" — DELIVERED orders (credits) and payouts (debits), merge-sorted in JS. */
  async listTransactions(accountId: string, page = 1, limit = 20) {
    const kitchen = await this.requireKitchen(accountId);

    const [orders, payouts] = await Promise.all([
      this.prisma.order.findMany({
        where: { kitchenId: kitchen.id, status: OrderStatus.DELIVERED },
        select: { id: true, orderNumber: true, totalAmount: true, createdAt: true, deliveredAt: true },
        orderBy: { createdAt: 'desc' },
        take: TRANSACTION_SOURCE_CAP,
      }),
      this.prisma.payout.findMany({
        where: { accountId },
        select: { id: true, amount: true, status: true, requestedAt: true, paidAt: true, source: true, windowStart: true },
        orderBy: { requestedAt: 'desc' },
        take: TRANSACTION_SOURCE_CAP,
      }),
    ]);

    const merged: MergedTransaction[] = [
      ...orders.map((o) => ({
        id: o.id,
        type: 'ORDER' as const,
        amount: o.totalAmount,
        sign: 1 as const,
        status: OrderStatus.DELIVERED as string,
        label: `Order #${o.orderNumber}`,
        occurredAt: o.deliveredAt ?? o.createdAt,
      })),
      ...payouts.map((p) => ({
        id: p.id,
        type: 'PAYOUT' as const,
        amount: p.amount,
        sign: -1 as const,
        status: p.status as string,
        label: p.source === 'WEEKLY_BATCH' && p.windowStart ? `Weekly payout (week of ${p.windowStart.toISOString().slice(0, 10)})` : 'Payout',
        occurredAt: p.paidAt ?? p.requestedAt,
      })),
    ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());

    const start = toSkip(page, limit);
    const items = merged.slice(start, start + limit);
    return paginate(items, page, limit, merged.length);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // OPS-FACING (V0 admin tool)
  // ──────────────────────────────────────────────────────────────────────────

  async adminList(status?: PayoutStatus) {
    const payouts = await this.prisma.payout.findMany({
      where: status ? { status } : { status: { in: [PayoutStatus.REQUESTED, PayoutStatus.PROCESSING] } },
      orderBy: { requestedAt: 'asc' },
      include: {
        account: { select: { id: true, phone: true, ownerName: true, kitchen: { select: { id: true, name: true } } } },
      },
    });

    return payouts.map((p) => ({
      ...this.toPayoutDto(p),
      account: { id: p.account.id, phone: p.account.phone, ownerName: p.account.ownerName },
      kitchen: p.account.kitchen ? { id: p.account.kitchen.id, name: p.account.kitchen.name } : null,
    }));
  }

  async adminProcess(id: string) {
    const payout = await this.requirePayout(id);
    if (payout.status !== PayoutStatus.REQUESTED) {
      throw new BadRequestException(`Cannot process a payout that is ${payout.status}`);
    }
    const updated = await this.claim(id, [PayoutStatus.REQUESTED], { status: PayoutStatus.PROCESSING, processedAt: new Date() });
    await this.notifyAccount(updated.accountId, 'Payout processing', `Your payout of ₹${updated.amount} is now being processed.`);
    return this.toPayoutDto(updated);
  }

  async adminComplete(id: string, transferRef: string) {
    const payout = await this.requirePayout(id);
    if (payout.status !== PayoutStatus.PROCESSING) {
      throw new BadRequestException(`Cannot complete a payout that is ${payout.status}`);
    }
    const updated = await this.claim(id, [PayoutStatus.PROCESSING], { status: PayoutStatus.PAID, paidAt: new Date(), transferRef });
    await this.notifyAccount(updated.accountId, 'Payout completed', `₹${updated.amount} has been transferred to your bank account.`);
    return this.toPayoutDto(updated);
  }

  async adminFail(id: string, reason: string) {
    const payout = await this.requirePayout(id);
    // A PAID payout has already left the building; failing it would free the
    // balance for a second payout.
    if (payout.status !== PayoutStatus.REQUESTED && payout.status !== PayoutStatus.PROCESSING) {
      throw new BadRequestException(`Cannot fail a payout that is ${payout.status}`);
    }
    const updated = await this.claim(id, [PayoutStatus.REQUESTED, PayoutStatus.PROCESSING], { status: PayoutStatus.FAILED, failureReason: reason });
    await this.notifyAccount(updated.accountId, 'Payout failed', reason);
    return this.toPayoutDto(updated);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * netEarnings = sum(DELIVERED order max(0, itemsTotal − discount)) × (1 − commission), floored to
   * whole rupees (GST and delivery fee excluded - see PLATFORM_COMMISSION_PERCENT's doc).
   * availableForPayout = max(0, netEarnings − totalPaidOut − pendingRequests).
   */
  async computeEarnings(kitchenId: string, accountId: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const [deliveredRows, paidAgg, pendingAgg] = await Promise.all([
      db.$queryRaw<{ base: bigint | number | null; net: bigint | number | null; tips: bigint | number | null }[]>`
        SELECT COALESCE(SUM(GREATEST("itemsTotal" - "discount", 0)), 0) AS base, ${sumNetSql('"orders"')} AS net,
               COALESCE(SUM(CASE WHEN "paymentStatus" = 'REFUNDED' THEN 0 ELSE "tipAmount" END), 0) AS tips
        FROM "orders"
        WHERE "kitchenId" = ${kitchenId} AND "status" = 'DELIVERED'::"OrderStatus"`,
      db.payout.aggregate({
        where: { accountId, status: PayoutStatus.PAID },
        _sum: { amount: true },
      }),
      db.payout.aggregate({
        where: { accountId, status: { in: [PayoutStatus.REQUESTED, PayoutStatus.PROCESSING] } },
        _sum: { amount: true },
      }),
    ]);

    const commissionBase = Number(deliveredRows[0]?.base ?? 0);
    // Per-order commission snapshot, plus customer tips: a tip is not part of the commission base, so it passes 100% to the kitchen.
    const tips = Number(deliveredRows[0]?.tips ?? 0);
    const netEarnings = Number(deliveredRows[0]?.net ?? 0) + tips;
    const totalPaidOut = paidAgg._sum.amount ?? 0;
    const pendingRequests = pendingAgg._sum.amount ?? 0;
    const availableForPayout = Math.max(0, netEarnings - totalPaidOut - pendingRequests);

    return { netEarnings, tips, totalPaidOut, pendingRequests, availableForPayout };
  }

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId }, select: { id: true } });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');
    return kitchen;
  }

  /** Atomic status transition so two admin clicks can't both act on the same payout. */
  private async claim(id: string, from: PayoutStatus[], data: Prisma.PayoutUpdateManyMutationInput): Promise<Payout> {
    const claimed = await this.prisma.payout.updateMany({ where: { id, status: { in: from } }, data });
    if (claimed.count === 0) throw new BadRequestException('This payout was already updated');
    return this.requirePayout(id);
  }

  private async requirePayout(id: string): Promise<Payout> {
    const payout = await this.prisma.payout.findUnique({ where: { id } });
    if (!payout) throw new NotFoundException('Payout not found');
    return payout;
  }

  /** Never allowed to fail the action it's attached to — logged and swallowed. */
  private async notifyAccount(accountId: string, title: string, body: string) {
    try {
      await this.notificationsService.create(accountId, NotificationCategory.GENERAL, title, body);
    } catch (err) {
      this.logger.error(`Failed to notify account ${accountId}: ${err}`);
    }
  }

  private maskBankAccount(bankAccount: { accountHolderName: string; accountNumberLast4: string; ifsc: string; bankName: string | null; isVerified: boolean }) {
    return {
      accountHolderName: bankAccount.accountHolderName,
      accountNumberMasked: `••••••${bankAccount.accountNumberLast4}`,
      ifsc: bankAccount.ifsc,
      bankName: bankAccount.bankName,
      isVerified: bankAccount.isVerified,
    };
  }

  private toPayoutDto(payout: Payout) {
    return {
      id: payout.id,
      amount: payout.amount,
      status: payout.status,
      transferRef: payout.transferRef,
      failureReason: payout.failureReason,
      requestedAt: payout.requestedAt,
      processedAt: payout.processedAt,
      paidAt: payout.paidAt,
      source: payout.source,
      windowStart: payout.windowStart,
      windowEnd: payout.windowEnd,
    };
  }
}
