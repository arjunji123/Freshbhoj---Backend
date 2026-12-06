import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DeliveryScheduleStatus, PaymentMethod, Prisma, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { KitchenSubscriptionsService } from '../../kitchen/portal/subscriptions/kitchen-subscriptions.service';
import { CustomerWalletService } from '../../customer/wallet/wallet.service';
import { getIstCalendarDate } from '../../../common/utils/kitchen';
import { AdminAuditService } from '../audit/admin-audit.service';
import { buildOrderBy, dateRangeFilter, paginate } from '../common';
import {
  AdminCancelSubscriptionDto, AdminPauseDto, AdminPlanActiveDto, AdminSkipDeliveryDto,
  ListAdminPlansQuery, ListAdminSubscriptionsQuery,
} from './admin-subscriptions.dto';

export const SUB_SORT = ['createdAt', 'startDate', 'pricePerCycle', 'status', 'planName'];
export const PLAN_SORT = ['createdAt', 'name', 'priceRs'];

const DAY_MS = 86_400_000;
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

const LIST_SELECT = {
  id: true, planName: true, planId: true, foodType: true, mealsPerDay: true, deliveryDays: true, deliveryTime: true,
  billingCycle: true, pricePerCycle: true, paymentMethod: true, status: true, startDate: true,
  approvedAt: true, pausedAt: true, pausedUntil: true, cancelledAt: true, createdAt: true,
  user: { select: { id: true, fullName: true, phone: true } },
  kitchen: { select: { id: true, name: true } },
  plan: { select: { id: true, name: true } },
} satisfies Prisma.SubscriptionSelect;

type Row = Prisma.SubscriptionGetPayload<{ select: typeof LIST_SELECT }>;

@Injectable()
export class AdminSubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subs: KitchenSubscriptionsService,
    private readonly wallet: CustomerWalletService,
    private readonly audit: AdminAuditService,
  ) {}

  private where(q: ListAdminSubscriptionsQuery): Prisma.SubscriptionWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.status && { status: { in: q.status } }),
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.userId && { userId: q.userId }),
      ...(q.planId && { planId: q.planId }),
      ...(range && { createdAt: range }),
      ...(q.q && {
        OR: [
          { planName: { contains: q.q, mode: 'insensitive' } },
          { user: { fullName: { contains: q.q, mode: 'insensitive' } } },
          { user: { phone: { contains: q.q } } },
          { kitchen: { name: { contains: q.q, mode: 'insensitive' } } },
        ],
      }),
    };
  }

  /** Two grouped queries for the whole page (no per-row queries). */
  private async decorate(rows: Row[]) {
    const ids = rows.map((r) => r.id);
    if (!ids.length) return [];
    const [dg, bg] = await Promise.all([
      this.prisma.subscriptionDelivery.groupBy({ by: ['subscriptionId', 'status'], where: { subscriptionId: { in: ids } }, _count: { _all: true } }),
      this.prisma.subscriptionBillingEvent.groupBy({
        by: ['subscriptionId'], where: { subscriptionId: { in: ids } },
        _count: { _all: true }, _sum: { amount: true }, _max: { cycleStart: true },
      }),
    ]);
    return rows.map(({ user, ...r }) => {
      const d = { scheduled: 0, dispatched: 0, skipped: 0 };
      for (const g of dg.filter((x) => x.subscriptionId === r.id)) {
        d[g.status.toLowerCase() as keyof typeof d] = g._count._all;
      }
      const b = bg.find((x) => x.subscriptionId === r.id);
      return {
        ...r, customer: user,
        deliveries: { ...d, total: d.scheduled + d.dispatched + d.skipped },
        billing: { cycles: b?._count._all ?? 0, totalBilled: b?._sum.amount ?? 0, lastCycleStart: b?._max.cycleStart ?? null },
      };
    });
  }

  async list(q: ListAdminSubscriptionsQuery) {
    const page = await paginate(this.prisma.subscription, {
      where: this.where(q), orderBy: buildOrderBy(q, SUB_SORT), select: LIST_SELECT,
    }, q);
    return { ...page, items: await this.decorate(page.items as Row[]) };
  }

  async csvRows(q: ListAdminSubscriptionsQuery, take: number) {
    const rows = await this.prisma.subscription.findMany({
      where: this.where(q), orderBy: buildOrderBy(q, SUB_SORT), select: LIST_SELECT, take,
    });
    return this.decorate(rows);
  }

  async detail(id: string) {
    const s = await this.prisma.subscription.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        kitchen: { select: { id: true, name: true, slug: true, contactPhone: true } },
        plan: true,
      },
    });
    if (!s) throw new NotFoundException('Subscription not found');
    const [deliveries, billingEvents, walletTxns, events] = await Promise.all([
      this.prisma.subscriptionDelivery.findMany({
        where: { subscriptionId: id }, orderBy: { date: 'asc' },
        include: { meal: { select: { id: true, name: true } } },
      }),
      this.prisma.subscriptionBillingEvent.findMany({ where: { subscriptionId: id }, orderBy: { cycleStart: 'desc' } }),
      this.prisma.customerWalletTransaction.findMany({ where: { referenceId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.adminAuditLog.findMany({
        where: { entityType: 'Subscription', entityId: id, action: { in: ['subscription.paused', 'subscription.resumed', 'subscription.cancelled', 'subscription.delivery-skipped'] } },
        orderBy: { createdAt: 'asc' }, select: { action: true, summary: true, metadata: true, createdAt: true },
      }),
    ]);
    const { user, ...sub } = s;
    const today = getIstCalendarDate();
    const counts = { scheduled: 0, dispatched: 0, skipped: 0 };
    for (const d of deliveries) counts[d.status.toLowerCase() as keyof typeof counts]++;
    const refunded = walletTxns.filter((t) => t.type === 'CREDIT' && t.reason === 'REFUND').reduce((a, t) => a + t.amountRs, 0);
    return {
      ...sub,
      customer: user,
      schedule: { deliveryDays: s.deliveryDays, deliveryTime: s.deliveryTime, mealsPerDay: s.mealsPerDay, startDate: s.startDate },
      pauseExpired: s.status === 'PAUSED' && !!s.pausedUntil && s.pausedUntil.getTime() <= today.getTime(),
      deliveries,
      deliveryCounts: { ...counts, total: deliveries.length },
      billingEvents,
      billing: {
        cycles: billingEvents.length,
        totalBilled: billingEvents.reduce((a, b) => a + b.amount, 0),
        refunded,
      },
      walletTransactions: walletTxns,
      adminHistory: events.map((e) => ({ action: e.action, ...(e.metadata as object), at: e.createdAt })),
    };
  }

  private async load(id: string) {
    const s = await this.prisma.subscription.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Subscription not found');
    return s;
  }

  private async claim(id: string, from: SubscriptionStatus[], data: Prisma.SubscriptionUpdateManyMutationInput, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const r = await db.subscription.updateMany({ where: { id, status: { in: from } }, data });
    if (r.count === 0) throw new ConflictException('This subscription was already updated — please refresh');
  }

  async pause(id: string, dto: AdminPauseDto) {
    const s = await this.load(id);
    if (s.status !== 'ACTIVE') throw new ConflictException(`Cannot pause a subscription that is ${s.status}`);
    let pausedUntil: Date | null = null;
    if (dto.until) {
      pausedUntil = new Date(`${dto.until}T00:00:00.000Z`);
      if (Number.isNaN(pausedUntil.getTime())) throw new BadRequestException('until is not a valid date');
      if (pausedUntil.getTime() <= getIstCalendarDate().getTime()) throw new BadRequestException('until must be a future date');
    }
    await this.claim(id, ['ACTIVE'], { status: 'PAUSED', pausedAt: new Date(), pausedUntil });
    await this.audit.log({ action: 'subscription.paused', entityType: 'Subscription', entityId: id, summary: 'Subscription paused by admin', metadata: { until: dto.until ?? null } });
    return { ok: true, status: 'PAUSED', pausedUntil };
  }

  async resume(id: string) {
    const s = await this.load(id);
    if (s.status !== 'PAUSED') throw new ConflictException(`Cannot resume a subscription that is ${s.status}`);
    await this.claim(id, ['PAUSED'], { status: 'ACTIVE', pausedAt: null, pausedUntil: null });
    const updated = await this.prisma.subscription.findUniqueOrThrow({ where: { id } });
    await this.subs.backfillDeliveries(updated);
    await this.subs.backfillBilling(updated);
    await this.audit.log({ action: 'subscription.resumed', entityType: 'Subscription', entityId: id, summary: 'Subscription resumed by admin' });
    return { ok: true, status: 'ACTIVE' };
  }

  async cancel(id: string, dto: AdminCancelSubscriptionDto) {
    const s = await this.load(id);
    if (!['PENDING', 'ACTIVE', 'PAUSED'].includes(s.status)) {
      throw new ConflictException(`Cannot cancel a subscription that is ${s.status}`);
    }
    const wantsRefund = dto.refund === true;
    if (wantsRefund && s.paymentMethod !== PaymentMethod.WALLET) {
      throw new ConflictException('Only wallet-paid subscriptions can be refunded to the wallet');
    }
    if (wantsRefund && s.status !== 'PENDING' && !dto.refundAmountRs) {
      throw new BadRequestException('refundAmountRs is required to refund an ACTIVE/PAUSED subscription');
    }
    if (!wantsRefund && dto.refundAmountRs) {
      throw new BadRequestException('refundAmountRs requires refund=true');
    }
    let refunded = 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sub-refund:${id}`}, 0))`;
      await this.claim(id, ['PENDING', 'ACTIVE', 'PAUSED'], { status: 'CANCELLED', cancelledAt: new Date() }, tx);
      if (wantsRefund) {
        if (s.status === 'PENDING') {
          // Existing rule: a never-approved wallet request gets its first cycle + coins back.
          const first = await tx.subscriptionBillingEvent.findFirst({ where: { subscriptionId: id }, orderBy: { cycleStart: 'asc' } });
          refunded = first?.amount ?? 0;
          await this.subs.refundUnapprovedWalletSubscription(tx, s, 'Subscription cancelled by FreshBhoj — refunded');
        } else {
          const [billed, back] = await Promise.all([
            tx.subscriptionBillingEvent.aggregate({ where: { subscriptionId: id }, _sum: { amount: true } }),
            tx.customerWalletTransaction.aggregate({ where: { referenceId: id, type: 'CREDIT', reason: 'REFUND' }, _sum: { amountRs: true } }),
          ]);
          const refundable = (billed._sum.amount ?? 0) - (back._sum.amountRs ?? 0);
          if (dto.refundAmountRs! > refundable) {
            throw new ConflictException(`Refund exceeds the refundable amount (₹${Math.max(refundable, 0)})`);
          }
          await this.wallet.credit(s.userId, dto.refundAmountRs!, 'REFUND', {
            referenceId: id, description: 'Subscription cancelled by FreshBhoj — partial refund', tx,
          });
          refunded = dto.refundAmountRs!;
        }
      }
      await tx.adminAuditLog.create({
        data: {
          action: 'subscription.cancelled', entityType: 'Subscription', entityId: id,
          summary: 'Subscription cancelled by admin', metadata: { reason: dto.reason, previousStatus: s.status, refunded },
        },
      });
    });
    return { ok: true, status: 'CANCELLED', previousStatus: s.status, refunded };
  }

  async skipDelivery(id: string, date: string, dto: AdminSkipDeliveryDto) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('date must be YYYY-MM-DD');
    const d = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new BadRequestException('date is not a valid calendar date');
    const s = await this.load(id);
    if (s.status !== 'ACTIVE' && s.status !== 'PAUSED') throw new ConflictException(`Cannot skip deliveries of a ${s.status} subscription`);
    if (d.getTime() < getIstCalendarDate().getTime()) throw new BadRequestException('Cannot skip a delivery in the past');
    if (d.getTime() > getIstCalendarDate().getTime() + 60 * DAY_MS) throw new BadRequestException('Can only skip deliveries within the next 60 days');

    let delivery = await this.prisma.subscriptionDelivery.findUnique({ where: { subscriptionId_date: { subscriptionId: id, date: d } } });
    if (!delivery) {
      if (!s.deliveryDays.includes(DAYS[d.getUTCDay()] as any)) throw new NotFoundException('No delivery is scheduled on that date');
      await this.prisma.subscriptionDelivery.createMany({ data: [{ subscriptionId: id, date: d }], skipDuplicates: true });
      delivery = await this.prisma.subscriptionDelivery.findUniqueOrThrow({ where: { subscriptionId_date: { subscriptionId: id, date: d } } });
    }
    const claimed = await this.prisma.subscriptionDelivery.updateMany({
      where: { id: delivery.id, status: DeliveryScheduleStatus.SCHEDULED },
      data: { status: DeliveryScheduleStatus.SKIPPED, skipReason: dto.reason },
    });
    if (claimed.count === 0) throw new ConflictException(`This delivery is already ${delivery.status}`);
    await this.audit.log({ action: 'subscription.delivery-skipped', entityType: 'Subscription', entityId: id, summary: `Delivery ${date} skipped by admin`, metadata: { date, reason: dto.reason } });
    return { ok: true, date, status: 'SKIPPED' };
  }

  // ───────────────────────── PLANS ─────────────────────────

  private planWhere(q: ListAdminPlansQuery): Prisma.SubscriptionPlanWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.status && { isActive: q.status === 'active' }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { kitchen: { name: { contains: q.q, mode: 'insensitive' } } }] }),
    };
  }

  private static PLAN_SELECT = {
    id: true, name: true, billingCycle: true, deliveryDays: true, mealsPerDay: true, priceRs: true, originalPriceRs: true,
    dietOptions: true, slotOptions: true, jainAvailable: true, isPopular: true, isActive: true, createdAt: true, updatedAt: true,
    kitchen: { select: { id: true, name: true } },
    _count: { select: { subscriptions: true } },
  } satisfies Prisma.SubscriptionPlanSelect;

  async plans(q: ListAdminPlansQuery) {
    const page = await paginate(this.prisma.subscriptionPlan, {
      where: this.planWhere(q), orderBy: buildOrderBy(q, PLAN_SORT), select: AdminSubscriptionsService.PLAN_SELECT,
    }, q);
    const ids = page.items.map((p: any) => p.id);
    const active = ids.length
      ? await this.prisma.subscription.groupBy({
          by: ['planId'], where: { planId: { in: ids }, status: { in: ['PENDING', 'ACTIVE', 'PAUSED'] } }, _count: { _all: true },
        })
      : [];
    return {
      ...page,
      items: page.items.map(({ _count, ...p }: any) => ({
        ...p, subscribers: { total: _count.subscriptions, open: active.find((a) => a.planId === p.id)?._count._all ?? 0 },
      })),
    };
  }

  async setPlanActive(id: string, dto: AdminPlanActiveDto) {
    const plan = await this.prisma.subscriptionPlan.findUnique({ where: { id }, select: { isActive: true } });
    if (!plan) throw new NotFoundException('Plan not found');
    await this.prisma.subscriptionPlan.update({ where: { id }, data: { isActive: dto.isActive } });
    return { ok: true, isActive: dto.isActive, changed: plan.isActive !== dto.isActive };
  }
}
