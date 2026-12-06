import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EscalationStatus, NotificationCategory, OrderStatus, SupportSenderType } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { NotificationsService } from '../../kitchen/portal/notifications/notifications.service';

export const ORDER_ISSUE_TYPES = [
  { value: 'LATE', label: 'Order is late', kitchenSide: true },
  { value: 'MISSING_ITEM', label: 'Item missing', kitchenSide: true },
  { value: 'WRONG_ITEM', label: 'Wrong item received', kitchenSide: true },
  { value: 'QUALITY', label: 'Food quality issue', kitchenSide: true },
  { value: 'PAYMENT_REFUND', label: 'Payment or refund', kitchenSide: false },
  { value: 'OTHER', label: 'Something else', kitchenSide: false },
] as const;
export type OrderIssueType = (typeof ORDER_ISSUE_TYPES)[number]['value'];

/** Size / rate limits (one place, tested). */
export const SUPPORT_LIMITS = {
  messageMax: 1000,
  messagesPerTicket: 60,
  messagesPerHour: 10,
  ticketsPerDay: 5,
  /** Help stays available for this long after the order was placed. */
  helpWindowDays: 60,
};

/**
 * Customer "Get help with this order". Reuses the existing support ticket model (`BhojAiEscalation`, shown in the
 * admin Support page) with source=ORDER_HELP, linked to the order and customer, plus a message thread
 * (`SupportMessage`). One open ticket per order: a second request on the same order continues it.
 */
@Injectable()
export class OrderSupportService {
  private readonly logger = new Logger(OrderSupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimitService,
    private readonly notifications: NotificationsService,
  ) {}

  private async ownedOrder(userId: string, orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, userId: true, orderNumber: true, status: true, createdAt: true, kitchenId: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.userId !== userId) throw new ForbiddenException('This order does not belong to you');
    return order;
  }

  private shapeTicket(t: {
    id: string; status: EscalationStatus; issueType: string | null; createdAt: Date; resolvedAt: Date | null; resolutionNote: string | null;
    messages: { id: string; sender: SupportSenderType; body: string; createdAt: Date }[];
  }) {
    return {
      id: t.id,
      status: t.status,
      issueType: t.issueType,
      createdAt: t.createdAt,
      resolvedAt: t.resolvedAt,
      resolutionNote: t.resolutionNote,
      messages: t.messages.map((m) => ({ id: m.id, sender: m.sender, body: m.body, createdAt: m.createdAt })),
    };
  }

  private async latestTicket(userId: string, orderId: string) {
    return this.prisma.bhojAiEscalation.findFirst({
      where: { userId, orderId, source: 'ORDER_HELP' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, status: true, issueType: true, createdAt: true, resolvedAt: true, resolutionNote: true,
        messages: { orderBy: { createdAt: 'asc' }, take: SUPPORT_LIMITS.messagesPerTicket + 5, select: { id: true, sender: true, body: true, createdAt: true } },
      },
    });
  }

  async get(userId: string, orderId: string) {
    const order = await this.ownedOrder(userId, orderId);
    const ticket = await this.latestTicket(userId, orderId);
    return {
      issueTypes: ORDER_ISSUE_TYPES.map(({ value, label }) => ({ value, label })),
      canOpen: this.canOpen(order),
      ticket: ticket ? this.shapeTicket(ticket) : null,
    };
  }

  private canOpen(order: { status: OrderStatus; createdAt: Date }) {
    if (order.status === OrderStatus.PENDING_PAYMENT) return false;
    return Date.now() - order.createdAt.getTime() <= SUPPORT_LIMITS.helpWindowDays * 86_400_000;
  }

  /** Open a help request (or continue the open one for this order). */
  async open(userId: string, orderId: string, issueType: OrderIssueType, message: string) {
    const order = await this.ownedOrder(userId, orderId);
    if (!this.canOpen(order)) {
      throw new BadRequestException(
        order.status === OrderStatus.PENDING_PAYMENT ? 'Help is available once the order has been placed' : 'This order is too old to open a help request - please contact support directly',
      );
    }
    const body = message.trim();
    if (body.length < 3) throw new BadRequestException('Please tell us a little more about the problem');
    await this.limiter.consumeOrThrow(`support:msg:${userId}`, SUPPORT_LIMITS.messagesPerHour, 3600, 'You are sending messages too fast - please try again in a little while');

    const result = await this.prisma.$transaction(async (tx) => {
      // Serialise concurrent "open" taps for the same order so only one ticket is ever created.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`order-support:${orderId}`}, 0))`;
      const open = await tx.bhojAiEscalation.findFirst({ where: { userId, orderId, source: 'ORDER_HELP', status: EscalationStatus.OPEN }, select: { id: true } });
      if (open) {
        const count = await tx.supportMessage.count({ where: { ticketId: open.id } });
        if (count >= SUPPORT_LIMITS.messagesPerTicket) throw new ConflictException('This conversation is full - please wait for our team to reply');
        await tx.supportMessage.create({ data: { ticketId: open.id, sender: SupportSenderType.CUSTOMER, body } });
        return { ticketId: open.id, created: false };
      }
      const since = new Date(Date.now() - 86_400_000);
      const today = await tx.bhojAiEscalation.count({ where: { userId, source: 'ORDER_HELP', createdAt: { gte: since } } });
      if (today >= SUPPORT_LIMITS.ticketsPerDay) {
        throw new ConflictException({ message: 'You have reached the daily limit for help requests - our team will get back to you on the open ones', code: 'SUPPORT_DAILY_LIMIT' });
      }
      const label = ORDER_ISSUE_TYPES.find((t) => t.value === issueType)!.label;
      const ticket = await tx.bhojAiEscalation.create({
        data: {
          source: 'ORDER_HELP', userId, orderId, issueType,
          reason: `Order #${order.orderNumber} - ${label}: ${body}`.slice(0, 500),
          messages: { create: { sender: SupportSenderType.CUSTOMER, body } },
        },
        select: { id: true },
      });
      return { ticketId: ticket.id, created: true };
    });

    if (result.created) await this.notifyKitchen(order, issueType, body);
    return { created: result.created, ...(await this.get(userId, orderId)) };
  }

  /** Customer follow-up on their latest ticket (a resolved ticket is reopened). */
  async reply(userId: string, orderId: string, message: string) {
    await this.ownedOrder(userId, orderId);
    const body = message.trim();
    if (body.length < 1) throw new BadRequestException('Write a message first');
    await this.limiter.consumeOrThrow(`support:msg:${userId}`, SUPPORT_LIMITS.messagesPerHour, 3600, 'You are sending messages too fast - please try again in a little while');
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`order-support:${orderId}`}, 0))`;
      const ticket = await tx.bhojAiEscalation.findFirst({ where: { userId, orderId, source: 'ORDER_HELP' }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true } });
      if (!ticket) throw new NotFoundException('No help request for this order yet');
      const count = await tx.supportMessage.count({ where: { ticketId: ticket.id } });
      if (count >= SUPPORT_LIMITS.messagesPerTicket) throw new ConflictException('This conversation is full - please wait for our team to reply');
      await tx.supportMessage.create({ data: { ticketId: ticket.id, sender: SupportSenderType.CUSTOMER, body } });
      if (ticket.status === EscalationStatus.RESOLVED) {
        await tx.bhojAiEscalation.update({ where: { id: ticket.id }, data: { status: EscalationStatus.OPEN, resolvedAt: null } });
      }
    });
    return this.get(userId, orderId);
  }

  /** Kitchen-side issues (late, missing, wrong, quality) ping the kitchen; payment/other stay with FreshBhoj only. Best-effort. */
  private async notifyKitchen(order: { id: string; orderNumber: string; kitchenId: string }, issueType: OrderIssueType, body: string) {
    const def = ORDER_ISSUE_TYPES.find((t) => t.value === issueType);
    if (!def?.kitchenSide) return;
    try {
      const kitchen = await this.prisma.kitchen.findUnique({ where: { id: order.kitchenId }, select: { accountId: true } });
      if (!kitchen?.accountId) return;
      await this.notifications.create(
        kitchen.accountId, NotificationCategory.ORDER, `Customer issue - Order #${order.orderNumber}`,
        `${def.label}: ${body}`.slice(0, 280), { orderId: order.id },
      );
    } catch (err) {
      this.logger.error(`Failed to notify kitchen of support request for ${order.id}: ${err}`);
    }
  }
}
