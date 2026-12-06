import { ConflictException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { adminAgg } from '../../../common/cache/ttl-cache';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { OrdersService } from '../../customer/orders/orders.service';
import { CustomerWalletService } from '../../customer/wallet/wallet.service';
import { ALLOWED_TRANSITIONS } from '../../customer/orders/orders.constants';
import { AdminAuditService } from '../audit/admin-audit.service';
import {
  addDaysYmd, buildOrderBy, dateRangeFilter, istDayStart, istTodayYmd, paginate,
} from '../common';
import {
  AdminCancelOrderDto, AdminOrderNoteDto, AdminOrderStatusDto, AdminRefundDto, ListAdminOrdersQuery,
} from './admin-orders.dto';
import { revenueOf } from '../../../common/utils/revenue';

export const ORDER_SORT: Record<string, string> = {
  placedAt: 'placedAt', createdAt: 'createdAt', totalAmount: 'totalAmount', status: 'status',
  orderNumber: 'orderNumber', deliveredAt: 'deliveredAt',
};

const LIST_SELECT = {
  id: true, orderNumber: true, status: true, paymentMethod: true, paymentStatus: true,
  itemsTotal: true, deliveryFee: true, taxes: true, discount: true, totalAmount: true, tipAmount: true, couponCode: true,
  slotType: true, scheduledFor: true, etaMinutes: true, placedAt: true, deliveredAt: true,
  cancelledAt: true, createdAt: true,
  user: { select: { id: true, fullName: true, phone: true } },
  kitchen: { select: { id: true, name: true } },
  items: { select: { quantity: true } },
} satisfies Prisma.OrderSelect;

type ListRow = Prisma.OrderGetPayload<{ select: typeof LIST_SELECT }>;

export function toOrderRow(o: ListRow) {
  const { user, kitchen, items, ...rest } = o;
  return {
    ...rest,
    customer: user,
    kitchen,
    itemLines: items.length,
    itemsCount: items.reduce((s, i) => s + i.quantity, 0),
    type: o.slotType === 'SCHEDULED' ? 'scheduled' : 'instant',
    eta: {
      etaMinutes: o.etaMinutes,
      expectedAt: o.slotType === 'SCHEDULED' && o.scheduledFor
        ? o.scheduledFor
        : new Date((o.placedAt ?? o.createdAt).getTime() + o.etaMinutes * 60_000),
    },
  };
}

@Injectable()
export class AdminOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly wallet: CustomerWalletService,
    private readonly audit: AdminAuditService,
  ) {}

  buildWhere(q: ListAdminOrdersQuery): Prisma.OrderWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    const AND: Prisma.OrderWhereInput[] = [];
    if (range) {
      // "placed date": placedAt, falling back to createdAt for never-placed (unpaid) orders.
      AND.push({ OR: [{ placedAt: range }, { placedAt: null, createdAt: range }] });
    }
    if (q.minTotal != null || q.maxTotal != null) {
      if (q.minTotal != null && q.maxTotal != null && q.minTotal > q.maxTotal) {
        throw new BadRequestException('minTotal must be <= maxTotal');
      }
      AND.push({ totalAmount: { ...(q.minTotal != null && { gte: q.minTotal }), ...(q.maxTotal != null && { lte: q.maxTotal }) } });
    }
    if (q.q) {
      const c = { contains: q.q, mode: 'insensitive' as const };
      AND.push({
        OR: [
          { orderNumber: c },
          { user: { fullName: c } },
          { user: { phone: { contains: q.q } } },
          { kitchen: { name: c } },
        ],
      });
    }
    return {
      ...(q.status && { status: { in: q.status } }),
      ...(q.paymentMethod && { paymentMethod: q.paymentMethod }),
      ...(q.paymentStatus && { paymentStatus: q.paymentStatus }),
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.userId && { userId: q.userId }),
      ...(q.type && { slotType: q.type === 'scheduled' ? 'SCHEDULED' : 'NOW' }),
      ...(q.couponCode && { couponCode: { equals: q.couponCode, mode: 'insensitive' } }),
      ...(AND.length && { AND }),
    } as Prisma.OrderWhereInput;
  }

  list(q: ListAdminOrdersQuery) {
    return paginate(
      this.prisma.order,
      { where: this.buildWhere(q), orderBy: buildOrderBy(q, ORDER_SORT, { field: 'createdAt' }), select: LIST_SELECT },
      q,
      toOrderRow,
    );
  }

  async csvRows(q: ListAdminOrdersQuery, take: number) {
    const rows = await this.prisma.order.findMany({
      where: this.buildWhere(q), orderBy: buildOrderBy(q, ORDER_SORT, { field: 'createdAt' }), select: LIST_SELECT, take,
    });
    return rows.map(toOrderRow);
  }

  stats() {
    return adminAgg('orders:stats', () => this.computeStats());
  }

  private async computeStats() {
    const today = istTodayYmd();
    const todayRange = { gte: istDayStart(today), lt: istDayStart(addDaysYmd(today, 1)) };
    const [byStatus, placedToday, deliveredToday, cancelledToday] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.order.aggregate({
        where: { placedAt: todayRange, status: { not: OrderStatus.PENDING_PAYMENT } },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true, discount: true },
      }),
      this.prisma.order.aggregate({
        where: { status: OrderStatus.DELIVERED, deliveredAt: todayRange },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true },
      }),
      this.prisma.order.count({ where: { status: OrderStatus.CANCELLED, cancelledAt: todayRange } }),
    ]);
    const counts = Object.fromEntries(Object.values(OrderStatus).map((s) => [s, 0])) as Record<string, number>;
    for (const r of byStatus) counts[r.status] = r._count._all;
    return {
      counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      today: {
        date: today,
        placedOrders: placedToday._count._all,
        placedValue: revenueOf(placedToday._sum),
        placedTips: placedToday._sum.tipAmount ?? 0,
        discountsGiven: placedToday._sum.discount ?? 0,
        deliveredOrders: deliveredToday._count._all,
        deliveredValue: revenueOf(deliveredToday._sum),
        deliveredTips: deliveredToday._sum.tipAmount ?? 0,
        cancelledOrders: cancelledToday,
      },
    };
  }

  async detail(id: string) {
    const o = await this.prisma.order.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true } },
        kitchen: { select: { id: true, name: true, slug: true, contactPhone: true, locality: true } },
        items: true,
        events: { orderBy: { createdAt: 'asc' } },
        messages: { orderBy: { createdAt: 'asc' } },
        deliveryPartner: true,
        reviews: { select: { id: true, rating: true, comment: true, isHidden: true, createdAt: true } },
        supportTickets: { orderBy: { createdAt: 'desc' }, select: { id: true, status: true, issueType: true, reason: true, createdAt: true, resolvedAt: true } },
      },
    });
    if (!o) throw new NotFoundException('Order not found');
    const [walletTxns, notes, refundRows, owedRows] = await Promise.all([
      this.prisma.customerWalletTransaction.findMany({
        where: { referenceId: id }, orderBy: { createdAt: 'asc' },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { action: 'order.note', entityType: 'Order', entityId: id },
        orderBy: { createdAt: 'desc' }, select: { id: true, summary: true, metadata: true, createdAt: true },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { action: 'order.refund.applied', entityType: 'Order', entityId: id },
        orderBy: { createdAt: 'asc' }, select: { metadata: true, createdAt: true },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { action: 'order.refund.owed', entityType: 'Order', entityId: id },
        orderBy: { createdAt: 'asc' }, select: { metadata: true, createdAt: true },
      }),
    ]);
    const owed = owedRows.reduce((s, r) => s + (Number((r.metadata as any)?.amount) || 0), 0);
    const refunded = walletTxns.filter((t) => t.type === 'CREDIT' && t.reason === 'REFUND').reduce((s, t) => s + t.amountRs, 0);
    const paidAmount = o.paymentStatus === 'PAID' || o.paymentStatus === 'REFUNDED' ? o.totalAmount : 0;
    const { user, items, events, messages, reviews, deliveryPartner, ...order } = o;
    return {
      ...order,
      type: o.slotType === 'SCHEDULED' ? 'scheduled' : 'instant',
      customer: user,
      items: items.map((i) => ({
        id: i.id, mealId: i.mealId, name: i.name, imageUrl: i.imageUrl, unitPrice: i.unitPrice,
        quantity: i.quantity, lineTotal: i.lineTotal, customizations: i.customizations,
        specialInstructions: i.specialInstructions,
      })),
      bill: {
        subtotal: o.itemsTotal,
        discount: o.discount,
        couponCode: o.couponCode,
        couponDiscount: o.discount - o.coinsRedeemed,
        coinsRedeemed: o.coinsRedeemed,
        gst: o.taxes,
        deliveryFee: o.deliveryFee,
        tip: o.tipAmount,
        total: o.totalAmount,
      },
      address: o.addressSnapshot,
      timeline: events,
      payment: {
        method: o.paymentMethod, status: o.paymentStatus, ref: o.paymentRef,
        paidAmount, refundedAmount: refunded, refundOwedAmount: owed, refundableAmount: Math.max(0, paidAmount - refunded - owed),
      },
      chat: messages,
      deliveryPartner,
      reviews,
      walletTransactions: walletTxns,
      refunds: [...refundRows, ...owedRows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((r) => ({ ...(r.metadata as object), at: r.createdAt })),
      notes: notes.map((n) => ({ id: n.id, note: (n.metadata as any)?.note ?? n.summary, at: n.createdAt })),
    };
  }

  /** Manual trigger for the scheduled-order promotion job (same code as the cron endpoint; idempotent). */
  promoteScheduled() {
    return this.orders.promoteDueScheduledOrders();
  }

  async cancel(id: string, dto: AdminCancelOrderDto) {
    const { previousStatus } = await this.orders.adminCancel(id, dto.reason, dto.refund ?? true);
    return { ok: true, previousStatus, status: OrderStatus.CANCELLED };
  }

  async setStatus(id: string, dto: AdminOrderStatusDto) {
    const order = await this.prisma.order.findUnique({ where: { id }, select: { status: true } });
    if (!order) throw new NotFoundException('Order not found');
    if (dto.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Use POST /admin/orders/:id/cancel to cancel an order');
    }
    if (order.status === OrderStatus.PENDING_PAYMENT) {
      throw new ConflictException('Order is awaiting payment; it cannot be advanced until payment is confirmed');
    }
    if (!ALLOWED_TRANSITIONS[order.status].includes(dto.status)) {
      throw new ConflictException(`Cannot move an order from ${order.status} to ${dto.status}`);
    }
    try {
      await this.orders.advanceStatus(id, dto.status, `[Admin] ${dto.note ?? 'Status updated by admin'}`);
    } catch (e) {
      if (e instanceof BadRequestException) throw new ConflictException(e.message);
      throw e;
    }
    return { ok: true, previousStatus: order.status, status: dto.status };
  }

  async refund(id: string, dto: AdminRefundDto) {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`order-refund:${id}`}, 0))`;
      const order = await tx.order.findUnique({
        where: { id },
        select: { id: true, userId: true, orderNumber: true, totalAmount: true, paymentStatus: true, paymentMethod: true },
      });
      if (!order) throw new NotFoundException('Order not found');

      if (dto.idempotencyKey) {
        const prior = await tx.adminAuditLog.findFirst({
          where: {
            action: { in: ['order.refund.applied', 'order.refund.owed'] }, entityType: 'Order', entityId: id,
            metadata: { path: ['idempotencyKey'], equals: dto.idempotencyKey },
          },
        });
        if (prior) return { ...(prior.metadata as object), replay: true };
      }

      if (order.paymentStatus !== PaymentStatus.PAID && order.paymentStatus !== PaymentStatus.REFUNDED) {
        throw new ConflictException(`Nothing was paid for this order (payment is ${order.paymentStatus})`);
      }
      const agg = await tx.customerWalletTransaction.aggregate({
        where: { referenceId: id, type: 'CREDIT', reason: 'REFUND' },
        _sum: { amountRs: true },
      });
      const owedRows = await tx.adminAuditLog.findMany({
        where: { action: 'order.refund.owed', entityType: 'Order', entityId: id }, select: { metadata: true },
      });
      const owedBefore = owedRows.reduce((s, r) => s + (Number((r.metadata as any)?.amount) || 0), 0);
      const alreadyRefunded = (agg._sum.amountRs ?? 0) + owedBefore;
      const refundable = order.totalAmount - alreadyRefunded;
      if (refundable <= 0) throw new ConflictException('This order has already been fully refunded');
      if (dto.amount > refundable) {
        throw new ConflictException(`Refund exceeds the refundable amount (₹${refundable} left of ₹${order.totalAmount})`);
      }
      if (dto.to === 'MANUAL') {
        const owedMeta = {
          amount: dto.amount, reason: dto.reason, to: 'MANUAL', idempotencyKey: dto.idempotencyKey ?? null,
          paymentMethod: order.paymentMethod, status: 'OWED', refundedTotal: alreadyRefunded + dto.amount,
          remainingRefundable: refundable - dto.amount,
        };
        await tx.adminAuditLog.create({
          data: {
            action: 'order.refund.owed', entityType: 'Order', entityId: id,
            summary: `Refund of ₹${dto.amount} owed to customer for order ${order.orderNumber} (${order.paymentMethod}) - pay manually`,
            metadata: owedMeta as Prisma.InputJsonValue,
          },
        });
        return { ...owedMeta, replay: false };
      }
      const { transaction } = await this.wallet.credit(order.userId, dto.amount, 'REFUND', {
        referenceId: id,
        description: `Refund for order #${order.orderNumber}: ${dto.reason}`.slice(0, 250),
        tx,
      });
      const fully = alreadyRefunded + dto.amount >= order.totalAmount;
      if (fully && order.paymentStatus !== PaymentStatus.REFUNDED) {
        await tx.order.update({ where: { id }, data: { paymentStatus: PaymentStatus.REFUNDED } });
      }
      const meta = {
        amount: dto.amount, reason: dto.reason, to: 'WALLET', idempotencyKey: dto.idempotencyKey ?? null,
        walletTransactionId: transaction.id, refundedTotal: alreadyRefunded + dto.amount,
        remainingRefundable: refundable - dto.amount,
      };
      await tx.adminAuditLog.create({
        data: {
          action: 'order.refund.applied', entityType: 'Order', entityId: id,
          summary: `Refunded ₹${dto.amount} to wallet for order ${order.orderNumber}`,
          metadata: meta as Prisma.InputJsonValue,
        },
      });
      return { ...meta, replay: false };
    });
    return { ok: true, ...result };
  }

  async addNote(id: string, dto: AdminOrderNoteDto) {
    const exists = await this.prisma.order.findUnique({ where: { id }, select: { orderNumber: true } });
    if (!exists) throw new NotFoundException('Order not found');
    const row = await this.prisma.adminAuditLog.create({
      data: {
        action: 'order.note', entityType: 'Order', entityId: id,
        summary: `Note on ${exists.orderNumber}`, metadata: { note: dto.note },
      },
    });
    return { ok: true, id: row.id, at: row.createdAt };
  }
}
