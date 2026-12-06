import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { CustomerNotificationCategory, NOTIFICATION_CATEGORIES } from './dto/notifications.dto';
import { orderStatusCopy } from './order-copy';

interface ReadState {
  /** Per-category effective marker: later of the global and the category marker. */
  threshold: Record<CustomerNotificationCategory, Date | null>;
  readIds: Set<string>;
}

interface Entry {
  id: string;
  category: CustomerNotificationCategory;
  title: string;
  body: string;
  data: Record<string, string> | null;
  createdAt: Date;
}

/**
 * Deepest `page * limit` one request will serve. Each source is read down to
 * `page * limit` rows and merge-sorted, so any page up to this depth is exact
 * (no silent truncation); beyond it we say so instead of returning wrong pages.
 */
const MAX_DEPTH = 10_000;

/** Subscription entry id suffix -> the status it describes. */
const SUB_STATES: Record<string, SubscriptionStatus> = {
  active: SubscriptionStatus.ACTIVE,
  paused: SubscriptionStatus.PAUSED,
  rejected: SubscriptionStatus.REJECTED,
  cancelled: SubscriptionStatus.CANCELLED,
};

/**
 * The customer notification inbox.
 *
 * Deliberately derived, not stored: every event a customer cares about already
 * has a durable record (order status events, kitchen chat messages, wallet
 * ledger, subscription lifecycle timestamps), written by whichever module
 * caused it — including the kitchen side. Reading those directly means no
 * producer can forget to notify, and nothing here needs to be kept in sync.
 * The only state of its own is `User.notificationsReadAt`: anything newer is
 * unread.
 */
@Injectable()
export class CustomerNotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, page = 1, limit = 20, category?: CustomerNotificationCategory) {
    const window = page * limit;
    if (window > MAX_DEPTH) {
      throw new BadRequestException('That page is too far back - filter by category or mark notifications as read');
    }
    const wants = (c: CustomerNotificationCategory) => !category || category === c;

    // One read-state fetch shared by the page and the counts (it used to be fetched twice).
    const state = await this.readState(userId);
    const [orderEvents, messages, wallet, subscriptions, replies, broadcasts, counts] = await Promise.all([
      wants('ORDER') ? this.orderEvents(userId, window) : [],
      wants('ORDER') ? this.kitchenMessages(userId, window) : [],
      wants('WALLET') ? this.walletCredits(userId, window) : [],
      wants('SUBSCRIPTION') ? this.subscriptionEvents(userId, window) : [],
      wants('ORDER') ? this.reviewReplies(userId, window) : [],
      wants('BROADCAST') ? this.broadcastEntries(userId, window) : [],
      this.countsFor(userId, category, { state }),
    ]);

    const merged = [...orderEvents, ...messages, ...wallet, ...subscriptions, ...replies, ...broadcasts].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
    const start = (page - 1) * limit;

    return {
      items: merged.slice(start, start + limit).map((e) => ({ ...e, isRead: this.isRead(e, state) })),
      meta: buildPageMeta(page, limit, counts.total),
      unreadCount: counts.unread,
    };
  }

  async unreadCount(userId: string, category?: CustomerNotificationCategory) {
    const { unread } = await this.countsFor(userId, category, { totals: false });
    return { unreadCount: unread };
  }

  /**
   * Without `category`: moves the global read marker (everything currently in
   * the inbox becomes read) - unchanged behaviour. With `category`: only that
   * category's marker moves.
   */
  async markAllRead(userId: string, category?: CustomerNotificationCategory) {
    const readAt = new Date();
    if (category) {
      await this.prisma.customerNotificationCategoryRead.upsert({
        where: { userId_category: { userId, category } },
        create: { userId, category, readAt },
        update: { readAt },
      });
    } else {
      await this.prisma.user.update({ where: { id: userId }, data: { notificationsReadAt: readAt } });
    }
    const unread = await this.unreadSummary(userId, category);
    return { readAt, category: category ?? null, ...unread };
  }

  /** Marks a single inbox item read. Idempotent; 404 unless it belongs to the caller. */
  async markRead(userId: string, notificationId: string) {
    const category = await this.resolveOwnedCategory(userId, notificationId);
    if (!category) throw new NotFoundException('Notification not found');

    const existing = await this.prisma.customerNotificationRead.findUnique({
      where: { userId_notificationId: { userId, notificationId } },
    });
    const readAt = existing?.readAt ?? new Date();
    if (!existing) {
      await this.prisma.customerNotificationRead.createMany({
        data: [{ userId, notificationId, readAt }],
        skipDuplicates: true,
      });
    }
    const unread = await this.unreadSummary(userId, category);
    return { notificationId, category, readAt, ...unread };
  }

  private async unreadSummary(userId: string, category?: CustomerNotificationCategory) {
    const state = await this.readState(userId);
    const opts = { state, totals: false };
    const [overall, perCategory] = await Promise.all([
      this.countsFor(userId, undefined, opts),
      Promise.all(NOTIFICATION_CATEGORIES.map(async (c) => [c, (await this.countsFor(userId, c, opts)).unread] as const)),
    ]);
    return {
      unreadCount: overall.unread,
      categoryUnreadCount: category ? (perCategory.find(([c]) => c === category)?.[1] ?? 0) : null,
      unreadByCategory: Object.fromEntries(perCategory) as Record<string, number>,
    };
  }

  /** Confirms the id's source row exists and is the caller's; returns its category. */
  private async resolveOwnedCategory(userId: string, id: string): Promise<CustomerNotificationCategory | null> {
    const idx = id.indexOf(':');
    if (idx < 1) return null;
    const kind = id.slice(0, idx);
    const rest = id.slice(idx + 1);
    switch (kind) {
      case 'order-event':
        return (await this.prisma.orderStatusEvent.count({
          where: { id: rest, order: { userId }, status: { not: OrderStatus.PENDING_PAYMENT } },
        }))
          ? 'ORDER'
          : null;
      case 'order-message':
        return (await this.prisma.orderMessage.count({ where: { id: rest, sender: 'KITCHEN', order: { userId } } }))
          ? 'ORDER'
          : null;
      case 'review-reply':
        return (await this.prisma.review.count({ where: { id: rest, userId, isHidden: false, replyText: { not: null } } })) ? 'ORDER' : null;
      case 'broadcast':
        return (await this.prisma.customerNotification.count({ where: { id: rest, userId } })) ? 'BROADCAST' : null;
      case 'wallet-transaction':
        return (await this.prisma.customerWalletTransaction.count({
          where: { id: rest, wallet: { userId }, type: 'CREDIT' },
        }))
          ? 'WALLET'
          : null;
      case 'subscription': {
        const [subId, state] = rest.split(':');
        if (!subId || !SUB_STATES[state]) return null;
        return (await this.prisma.subscription.count({ where: { id: subId, userId, status: SUB_STATES[state] } }))
          ? 'SUBSCRIPTION'
          : null;
      }
      default:
        return null;
    }
  }

  // ── Sources ────────────────────────────────────────────────────────────────

  private async orderEvents(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.orderStatusEvent.findMany({
      where: { order: { userId }, status: { not: OrderStatus.PENDING_PAYMENT } },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        status: true,
        note: true,
        createdAt: true,
        order: { select: { id: true, orderNumber: true, kitchen: { select: { name: true } } } },
      },
    });

    return rows.map((r) => {
      const copy = this.orderCopy(r.status, r.order.orderNumber, r.order.kitchen.name, r.note);
      return {
        id: `order-event:${r.id}`,
        category: 'ORDER' as const,
        title: copy.title,
        body: copy.body,
        data: { orderId: r.order.id, status: r.status },
        createdAt: r.createdAt,
      };
    });
  }

  private async kitchenMessages(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.orderMessage.findMany({
      where: { sender: 'KITCHEN', order: { userId } },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        body: true,
        createdAt: true,
        order: { select: { id: true, orderNumber: true, kitchen: { select: { name: true } } } },
      },
    });

    return rows.map((r) => ({
      id: `order-message:${r.id}`,
      category: 'ORDER' as const,
      title: `${r.order.kitchen.name} sent you a message`,
      body: r.body,
      data: { orderId: r.order.id },
      createdAt: r.createdAt,
    }));
  }

  /** A kitchen replied to the customer's review (hidden reviews and deleted replies drop out). */
  private async reviewReplies(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.review.findMany({
      where: { userId, isHidden: false, replyText: { not: null } },
      orderBy: { replyAt: 'desc' },
      take,
      select: { id: true, replyText: true, replyAt: true, kitchenId: true, kitchen: { select: { name: true } } },
    });
    return rows.map((r) => ({
      id: `review-reply:${r.id}`,
      category: 'ORDER' as const,
      title: `${r.kitchen.name} replied to your review`,
      body: r.replyText!.length > 140 ? `${r.replyText!.slice(0, 137)}...` : r.replyText!,
      data: { reviewId: r.id, kitchenId: r.kitchenId },
      createdAt: r.replyAt ?? new Date(0),
    }));
  }

  /** Admin broadcasts delivered to this customer (stored rows, see `CustomerNotification`). */
  private async broadcastEntries(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.customerNotification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take,
      select: { id: true, title: true, body: true, deepLink: true, broadcastId: true, createdAt: true },
    });
    return rows.map((r) => ({
      id: `broadcast:${r.id}`,
      category: 'BROADCAST' as const,
      title: r.title,
      body: r.body,
      data: { ...(r.broadcastId && { broadcastId: r.broadcastId }), ...(r.deepLink && { deepLink: r.deepLink }) },
      createdAt: r.createdAt,
    }));
  }

  private async walletCredits(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.customerWalletTransaction.findMany({
      where: { wallet: { userId }, type: 'CREDIT' },
      orderBy: { createdAt: 'desc' },
      take,
      select: { id: true, reason: true, amountRs: true, description: true, createdAt: true },
    });

    return rows.map((r) => ({
      id: `wallet-transaction:${r.id}`,
      category: 'WALLET' as const,
      title:
        r.reason === 'REFUND'
          ? `₹${r.amountRs} refunded to your wallet`
          : r.reason === 'ADMIN_ADJUSTMENT'
            ? `₹${r.amountRs} credited to your wallet by FreshBhoj`
            : `₹${r.amountRs} added to your wallet`,
      body: r.description,
      data: { walletTransactionId: r.id },
      createdAt: r.createdAt,
    }));
  }

  private async subscriptionEvents(userId: string, take: number): Promise<Entry[]> {
    const rows = await this.prisma.subscription.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take,
      select: {
        id: true,
        planName: true,
        status: true,
        rejectionReason: true,
        approvedAt: true,
        pausedAt: true,
        cancelledAt: true,
        updatedAt: true,
        kitchen: { select: { name: true } },
      },
    });

    // One entry per subscription, describing where it stands now — a
    // subscription that went approved → paused should read "paused", not both.
    const out: Entry[] = [];
    for (const s of rows) {
      const data = { subscriptionId: s.id };
      const kitchen = s.kitchen.name;
      switch (s.status) {
        case SubscriptionStatus.ACTIVE:
          out.push({
            id: `subscription:${s.id}:active`,
            category: 'SUBSCRIPTION',
            title: 'Subscription approved',
            body: `${kitchen} approved your ${s.planName} plan.`,
            data,
            createdAt: s.approvedAt ?? s.updatedAt,
          });
          break;
        case SubscriptionStatus.PAUSED:
          out.push({
            id: `subscription:${s.id}:paused`,
            category: 'SUBSCRIPTION',
            title: 'Subscription paused',
            body: `Your ${s.planName} plan with ${kitchen} is on hold.`,
            data,
            createdAt: s.pausedAt ?? s.updatedAt,
          });
          break;
        case SubscriptionStatus.REJECTED:
          out.push({
            id: `subscription:${s.id}:rejected`,
            category: 'SUBSCRIPTION',
            title: 'Subscription request declined',
            body: s.rejectionReason ?? `${kitchen} could not take your ${s.planName} request.`,
            data,
            createdAt: s.updatedAt,
          });
          break;
        case SubscriptionStatus.CANCELLED:
          out.push({
            id: `subscription:${s.id}:cancelled`,
            category: 'SUBSCRIPTION',
            title: 'Subscription cancelled',
            body: `Your ${s.planName} plan with ${kitchen} has ended.`,
            data,
            createdAt: s.cancelledAt ?? s.updatedAt,
          });
          break;
        default:
          break; // PENDING: the customer just made this request themselves.
      }
    }
    return out;
  }

  // ── Counts / read state ────────────────────────────────────────────────────

  private async countsFor(
    userId: string,
    category?: CustomerNotificationCategory,
    opts: { state?: ReadState; totals?: boolean } = {},
  ) {
    const state = opts.state ?? (await this.readState(userId));
    const wantTotals = opts.totals !== false;
    const wants = (c: CustomerNotificationCategory) => !category || category === c;
    const after = (c: CustomerNotificationCategory) => (state.threshold[c] ? { gt: state.threshold[c]! } : undefined);
    const idsOf = (prefix: string) =>
      [...state.readIds].filter((i) => i.startsWith(prefix)).map((i) => i.slice(prefix.length));

    const orderEventWhere = { order: { userId }, status: { not: OrderStatus.PENDING_PAYMENT } };
    const messageWhere = { sender: 'KITCHEN' as const, order: { userId } };
    const replyWhere = { userId, isHidden: false, replyText: { not: null } };
    const walletWhere = { wallet: { userId }, type: 'CREDIT' as const };
    const subWhere = { userId, status: { not: SubscriptionStatus.PENDING } };

    // Totals are only needed for the paginated list's meta; the unread-count badge skips these 6 queries.
    const totalsPromise = Promise.all([
      wantTotals && wants('ORDER') ? this.prisma.orderStatusEvent.count({ where: orderEventWhere }) : 0,
      wantTotals && wants('ORDER') ? this.prisma.orderMessage.count({ where: messageWhere }) : 0,
      wantTotals && wants('ORDER') ? this.prisma.review.count({ where: replyWhere }) : 0,
      wantTotals && wants('WALLET') ? this.prisma.customerWalletTransaction.count({ where: walletWhere }) : 0,
      wantTotals && wants('SUBSCRIPTION') ? this.prisma.subscription.count({ where: subWhere }) : 0,
      wantTotals && wants('BROADCAST') ? this.prisma.customerNotification.count({ where: { userId } }) : 0,
    ]);

    // Per-item reads of subscription entries: `subscription:<id>:<state>`
    const subRead = idsOf('subscription:')
      .map((r) => r.split(':'))
      .filter(([sid, st]) => sid && SUB_STATES[st])
      .map(([sid, st]) => ({ id: sid, status: SUB_STATES[st] }));
    const subTimeOr = (th: { gt: Date } | undefined) =>
      th
        ? [
            { status: SubscriptionStatus.ACTIVE, approvedAt: th },
            { status: SubscriptionStatus.PAUSED, pausedAt: th },
            { status: SubscriptionStatus.CANCELLED, cancelledAt: th },
            { status: SubscriptionStatus.REJECTED, updatedAt: th },
          ]
        : [{ status: { not: SubscriptionStatus.PENDING } }];

    const [totals, unread] = await Promise.all([totalsPromise, Promise.all([
      wants('ORDER')
        ? this.prisma.orderStatusEvent.count({
            where: { ...orderEventWhere, createdAt: after('ORDER'), id: { notIn: idsOf('order-event:') } },
          })
        : 0,
      wants('ORDER')
        ? this.prisma.orderMessage.count({
            where: { ...messageWhere, createdAt: after('ORDER'), id: { notIn: idsOf('order-message:') } },
          })
        : 0,
      wants('ORDER')
        ? this.prisma.review.count({
            where: { ...replyWhere, replyAt: { ...(after('ORDER') ?? {}) }, id: { notIn: idsOf('review-reply:') } },
          })
        : 0,
      wants('WALLET')
        ? this.prisma.customerWalletTransaction.count({
            where: { ...walletWhere, createdAt: after('WALLET'), id: { notIn: idsOf('wallet-transaction:') } },
          })
        : 0,
      wants('SUBSCRIPTION')
        ? this.prisma.subscription.count({
            where: {
              userId,
              AND: [{ OR: subTimeOr(after('SUBSCRIPTION')) }, ...subRead.map((r) => ({ NOT: r }))],
            },
          })
        : 0,
      wants('BROADCAST')
        ? this.prisma.customerNotification.count({
            where: { userId, createdAt: after('BROADCAST'), id: { notIn: idsOf('broadcast:') } },
          })
        : 0,
    ])]);

    return {
      total: totals.reduce((a, b) => a + b, 0),
      unread: unread.reduce((a, b) => a + b, 0),
    };
  }

  private async readState(userId: string): Promise<ReadState> {
    const [user, cats, reads] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { notificationsReadAt: true } }),
      this.prisma.customerNotificationCategoryRead.findMany({ where: { userId } }),
      this.prisma.customerNotificationRead.findMany({ where: { userId }, select: { notificationId: true } }),
    ]);
    const global = user?.notificationsReadAt ?? null;
    const threshold = {} as Record<CustomerNotificationCategory, Date | null>;
    for (const c of NOTIFICATION_CATEGORIES) {
      const cat = cats.find((r) => r.category === c)?.readAt ?? null;
      threshold[c] = global && cat ? (global > cat ? global : cat) : (global ?? cat);
    }
    return { threshold, readIds: new Set(reads.map((r) => r.notificationId)) };
  }

  private isRead(e: Entry, state: ReadState): boolean {
    const th = state.threshold[e.category];
    return (th !== null && e.createdAt.getTime() <= th.getTime()) || state.readIds.has(e.id);
  }

  private orderCopy(status: OrderStatus, orderNumber: string, kitchen: string, note: string | null) {
    return orderStatusCopy(status, orderNumber, kitchen, note);
  }
}
