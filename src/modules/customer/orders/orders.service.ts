import { resolveCommissionPercent } from '../../../common/utils/commission';
import { activeKitchenWhere, demoKitchenWhere, isKitchenCustomerVisible } from '../../../common/utils/demo';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { assertPaymentMethodAllowed, assertPaymentsEnabled, defaultPaymentMethod } from '../../../common/utils/payments';
import { ratingOrNull } from '../../../common/utils/rating';
import {
  CoinTransactionReason,
  DeliverySlotType,
  NotificationCategory,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  GoalTag,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CartService } from '../cart/cart.service';
import { CouponsService } from '../../platform/coupons/coupons.service';
import { ReferralService } from '../../platform/referral/referral.service';
import { AddressesService } from '../addresses/addresses.service';
import { NotificationsService } from '../../kitchen/portal/notifications/notifications.service';
import { OrderMessagesService } from './order-messages.service';
import { PushService } from '../../platform/push/push.service';
import { orderStatusCopy } from '../notifications/order-copy';
import { CustomerWalletService } from '../wallet/wallet.service';
import { buildPriceBreakdown, generateOrderNumber, PRICING } from '../../../common/utils/pricing';
import { getIstTodayDateOnly, isKitchenOpenNow } from '../../../common/utils/kitchen';
import { formatCalendarDay, holidayRowCalendarDay } from '../../../common/utils/closures';
import { getCheckoutLimit } from '../../../common/utils/checkout-config';
import { buildSlotDays, checkScheduledSlot, istDayLabel, istTimeLabel } from '../../../common/utils/schedule';
import { Paginated, paginate, toSkip } from '../../../common/dto/pagination.dto';
import {
  CUSTOMER_ACTIVE_STATUSES,
  ALLOWED_TRANSITIONS,
  CUSTOMER_CANCELLABLE,
  getSupportWhatsapp,
  TRACKING_STEPS,
} from './orders.constants';
import { buildFitStreak } from './fit-streak';
import { CancelOrderDto, ConfirmPaymentDto, PlaceOrderDto } from './dto/orders.dto';

const ORDER_INCLUDE = Prisma.validator<Prisma.OrderInclude>()({
  items: true,
  events: { orderBy: { createdAt: 'asc' } },
  kitchen: {
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      isVerified: true,
      rating: true,
      contactPhone: true,
      locality: true,
      latitude: true,
      longitude: true,
    },
  },
  deliveryPartner: {
    select: { id: true, name: true, phone: true, photoUrl: true, vehicleNumber: true },
  },
  reviews: { select: { id: true, rating: true } },
});

/**
 * Order numbers are short, human-facing and random, so two orders can (rarely) draw the same one. The unique
 * index turns that into a P2002; the whole transaction has rolled back, so just run it again with a new number
 * instead of failing the customer's checkout with a 409.
 */
async function retryOnOrderNumberClash<T>(run: () => Promise<T>, attempts = 6): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      const clash =
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002' &&
        JSON.stringify(e.meta?.target ?? '').includes('orderNumber');
      if (!clash || i >= attempts) throw e;
    }
  }
}

type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly couponsService: CouponsService,
    private readonly referralService: ReferralService,
    private readonly addressesService: AddressesService,
    private readonly notificationsService: NotificationsService,
    private readonly orderMessagesService: OrderMessagesService,
    private readonly customerWalletService: CustomerWalletService,
    private readonly push: PushService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // PLACE ORDER — turns the live cart into an immutable order
  // ──────────────────────────────────────────────────────────────────────────

  async placeOrder(userId: string, dto: PlaceOrderDto) {
    const items = await this.cartService.getDetailedItems(userId);
    if (!items.length) throw new BadRequestException('Your cart is empty');

    const unavailable = items.filter((i) => !i.meal.isAvailable);
    if (unavailable.length) {
      throw new BadRequestException(
        `${unavailable.map((i) => i.meal.name).join(', ')} is no longer available. Please update your cart.`,
      );
    }

    const kitchen = items[0].meal.kitchen;
    const isScheduled = dto.slotType === DeliverySlotType.SCHEDULED;
    const kitchenOpen = isKitchenOpenNow({
      opensAt: kitchen.opensAt,
      closesAt: kitchen.closesAt,
      operatingHours: kitchen.operatingHours,
      holidayOverride: kitchen.holidayOverrides?.[0] ?? null,
    });
    // A scheduled order is validated against the kitchen's hours AT THE SLOT (below), not against "open right now".
    if (!isKitchenCustomerVisible(kitchen) || !kitchen.isAcceptingOrders || (!isScheduled && !kitchenOpen)) {
      throw new BadRequestException(`${kitchen.name} is not accepting orders right now`);
    }

    const address = await this.addressesService.findOne(userId, dto.addressId);

    let scheduledFor: Date | null = null;
    if (isScheduled) {
      if (!dto.scheduledFor) throw new BadRequestException('Pick a delivery time for a scheduled order');
      scheduledFor = new Date(dto.scheduledFor);
      const override = await this.prisma.kitchenHolidayOverride.findFirst({
        where: { kitchenId: kitchen.id, date: getIstTodayDateOnly(scheduledFor) },
        select: { isClosed: true, session1Start: true, session1End: true, session2Start: true, session2End: true },
      });
      const check = checkScheduledSlot({
        when: scheduledFor,
        prepTimeMins: kitchen.prepTimeMins,
        schedule: { opensAt: kitchen.opensAt, closesAt: kitchen.closesAt, operatingHours: kitchen.operatingHours, holidayOverride: override },
      });
      if (check.ok === false) throw new BadRequestException({ message: check.message, code: `SLOT_${check.code}` });
    }

    const tipAmount = dto.tipAmount ?? 0;
    const tipMax = getCheckoutLimit('tipMaxRs');
    if (tipAmount > tipMax) throw new BadRequestException(`Tips can be up to ₹${tipMax}`);

    // Required / min / max customisation groups must still hold at checkout.
    this.cartService.assertCartLinesValid(items);

    // Re-price server-side. Never trust totals computed on the device.
    const pricedLines = items.map((item) => ({ item, priced: this.cartService.priceLine(item) }));
    const itemsTotal = pricedLines.reduce((sum, l) => sum + l.priced.lineTotal, 0);

    if (itemsTotal < PRICING.MIN_ORDER_VALUE) {
      throw new BadRequestException(`Minimum order value is ₹${PRICING.MIN_ORDER_VALUE}`);
    }

    const cart = await this.cartService.ensureCart(userId);
    const coupon = await this.couponsService.evaluate(cart.couponCode, itemsTotal, userId, kitchen.id);
    if (cart.couponCode && !coupon.valid) {
      // A coupon the customer saw applied is no longer usable (exhausted, expired, below minimum...).
      // Never silently place the order at a different price: drop it from the cart and make them re-confirm.
      await this.dropCartCoupon(cart.id);
      throw this.couponUnavailable(coupon.reason);
    }
    const coins = await this.referralService.evaluateRedemption(userId, itemsTotal, cart.coinsToRedeem);
    const pricing = buildPriceBreakdown(itemsTotal, coupon.discount, coins.discount, tipAmount);

    const paymentMethod = dto.paymentMethod ?? defaultPaymentMethod();
    assertPaymentMethodAllowed(paymentMethod);
    // COD skips the gateway and goes straight to PLACED (cash changes hands on
    // delivery); WALLET also goes straight to PLACED — the debit below *is*
    // the payment, there's no gateway round-trip to wait for. Everything else
    // waits for /confirm-payment before the kitchen ever sees the order.
    const isCod = paymentMethod === PaymentMethod.COD;
    const isWallet = paymentMethod === PaymentMethod.WALLET;
    const isImmediate = isCod || isWallet;
    // A scheduled order is created SCHEDULED (paid/reserved) and only enters the kitchen queue when the promotion job releases it.
    const status = !isImmediate ? OrderStatus.PENDING_PAYMENT : isScheduled ? OrderStatus.SCHEDULED : OrderStatus.PLACED;

    let order;
    try {
      order = await retryOnOrderNumberClash(() => this.prisma.$transaction(async (tx) => {
      const kitchenCommission = await tx.kitchen.findUnique({ where: { id: kitchen.id }, select: { commissionPercentOverride: true } });
      const created = await tx.order.create({
        data: {
          // Frozen at creation: later changes to the commission never touch an existing order.
          commissionPercent: resolveCommissionPercent(kitchenCommission?.commissionPercentOverride),
          orderNumber: generateOrderNumber(),
          userId,
          kitchenId: kitchen.id,
          addressId: address.id,
          addressSnapshot: {
            label: address.label,
            customLabel: address.customLabel,
            receiverName: address.receiverName,
            receiverPhone: address.receiverPhone,
            line1: address.line1,
            line2: address.line2,
            landmark: address.landmark,
            locality: address.locality,
            city: address.city,
            state: address.state,
            pincode: address.pincode,
            latitude: address.latitude,
            longitude: address.longitude,
          } as Prisma.InputJsonValue,
          status,
          itemsTotal: pricing.itemsTotal,
          deliveryFee: pricing.deliveryFee,
          taxes: pricing.taxes,
          discount: pricing.discount,
          totalAmount: pricing.totalAmount,
          tipAmount: pricing.tipAmount,
          couponCode: coupon.valid ? coupon.code : null,
          coinsRedeemed: coins.redeemed,
          sourceStoryId: cart.sourceStoryId,
          sourceReelId: cart.sourceReelId,
          paymentMethod,
          paymentStatus: isWallet ? PaymentStatus.PAID : isCod ? PaymentStatus.PENDING : PaymentStatus.PROCESSING,
          slotType: dto.slotType ?? DeliverySlotType.NOW,
          scheduledFor,
          orderNotes: dto.orderNotes,
          etaMinutes: kitchen.prepTimeMins + 15,
          placedAt: isImmediate && !isScheduled ? new Date() : null,
          items: {
            create: pricedLines.map(({ item, priced }) => ({
              mealId: item.meal.id,
              name: item.meal.name,
              imageUrl: item.meal.images[0] ?? null,
              unitPrice: priced.unitPrice,
              quantity: item.quantity,
              customizations: priced.selected.map((o) => ({
                id: o.id,
                name: o.name,
                priceDelta: o.priceDelta,
              })) as Prisma.InputJsonValue,
              lineTotal: priced.lineTotal,
              specialInstructions: item.specialInstructions,
            })),
          },
          ...(isImmediate && {
            events: {
              create: {
                status,
                note: `${isScheduled && scheduledFor ? `Scheduled for ${istDayLabel(scheduledFor)}, ${istTimeLabel(scheduledFor)}` : 'Order placed'} (${isWallet ? 'paid via Wallet' : 'Cash on Delivery'})`,
              },
            },
          }),
        },
        include: ORDER_INCLUDE,
      });

      if (isWallet) {
        // The debit *is* the payment — insufficient balance throws here and
        // rolls back the whole order creation, same as every other
        // wallet-funded charge in this codebase.
        await this.customerWalletService.debit(userId, pricing.totalAmount, 'ORDER_PAYMENT', {
          referenceId: created.id,
          description: `Order #${created.orderNumber}`,
          tx,
        });
      }

      if (isImmediate) {
        // Emptying the cart doubles as a guard against a double-submit: if a
        // concurrent request already consumed these items, abort this order.
        const cleared = await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        if (cleared.count === 0) {
          throw new ConflictException('Your cart changed — this order was already placed');
        }
        await tx.cart.update({
          where: { id: cart.id },
          data: { couponCode: null, coinsToRedeem: 0, sourceStoryId: null, sourceReelId: null },
        });
        if (coupon.valid && coupon.code) {
          await this.consumeCouponInTx(tx, userId, created.id, coupon.code);
        }
        if (coins.redeemed > 0) {
          await this.debitCoins(tx, userId, coins.redeemed);
        }
        await Promise.all(
          pricedLines.map(({ item }) =>
            tx.meal.update({
              where: { id: item.meal.id },
              data: { orderCount: { increment: item.quantity } },
            }),
          ),
        );
      }

      return created;
    }));
    } catch (e) {
      // Lost the race for the last redemption (or hit the per-user limit) inside the transaction:
      // everything rolled back, so only the cart's coupon needs clearing.
      if (e instanceof ConflictException && (e.getResponse() as any)?.code === 'COUPON_UNAVAILABLE') {
        await this.dropCartCoupon(cart.id);
      }
      throw e;
    }

    this.logger.log(`Order ${order.orderNumber} created for user ${userId} (${status})`);
    if (isImmediate && !isScheduled) await this.notifyKitchenNewOrder(order);
    else if (isScheduled && isImmediate) await this.notifyKitchenScheduled(order);
    return this.toOrderDetail(order);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CONFIRM PAYMENT — gateway callback / client confirmation
  // ──────────────────────────────────────────────────────────────────────────

  async confirmPayment(userId: string, orderId: string, dto: ConfirmPaymentDto) {
    // The client saying "paid" is not proof of payment. Until a gateway verifies
    // server-side, nothing may flip an order to PAID.
    assertPaymentsEnabled('Online payment');
    const order = await this.getOwnedOrder(userId, orderId);

    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('This order is not awaiting payment');
    }

    const cart = await this.cartService.ensureCart(userId);

    const updated = await this.prisma.$transaction(async (tx) => {
      // Claim the PENDING_PAYMENT -> PLACED transition atomically so a double
      // tap / retried callback can't debit coins and bump counters twice.
      const target = order.slotType === DeliverySlotType.SCHEDULED ? OrderStatus.SCHEDULED : OrderStatus.PLACED;
      const claimed = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.PENDING_PAYMENT },
        data: { status: target },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This order is not awaiting payment');
      }
      const result = await tx.order.update({
        where: { id: orderId },
        data: {
          status: target,
          paymentStatus: PaymentStatus.PAID,
          paymentRef: dto.paymentRef,
          placedAt: target === OrderStatus.PLACED ? new Date() : null,
          events: { create: { status: target, note: target === OrderStatus.SCHEDULED ? 'Payment successful - scheduled' : 'Payment successful' } },
        },
        include: ORDER_INCLUDE,
      });

      // The cart is only emptied once money has actually moved — a failed
      // payment leaves the customer's cart intact so they can retry.
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { couponCode: null, coinsToRedeem: 0, sourceStoryId: null, sourceReelId: null },
      });

      if (result.couponCode) {
        await tx.coupon.updateMany({
          where: { code: result.couponCode },
          data: { usedCount: { increment: 1 } },
        });
      }

      if (result.coinsRedeemed > 0) {
        await this.debitCoins(tx, userId, result.coinsRedeemed);
      }

      await Promise.all(
        result.items
          .filter((i) => i.mealId)
          .map((i) =>
            tx.meal.update({
              where: { id: i.mealId as string },
              data: { orderCount: { increment: i.quantity } },
            }),
          ),
      );

      return result;
    });

    if (updated.status === OrderStatus.SCHEDULED) await this.notifyKitchenScheduled(updated);
    else await this.notifyKitchenNewOrder(updated);
    return this.toOrderDetail(updated);
  }

  async failPayment(userId: string, orderId: string) {
    const order = await this.getOwnedOrder(userId, orderId);
    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException('This order is not awaiting payment');
    }

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.FAILED },
      include: ORDER_INCLUDE,
    });

    return this.toOrderDetail(updated);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // READ
  // ──────────────────────────────────────────────────────────────────────────

  async findAll(userId: string, page = 1, limit = 20, status?: OrderStatus[]): Promise<Paginated<any>> {
    const where: Prisma.OrderWhereInput = {
      userId,
      ...(status?.length && { status: { in: status } }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: toSkip(page, limit),
        take: limit,
      }),
      this.prisma.order.count({ where }),
    ]);

    return paginate(rows.map((r) => this.toOrderCard(r)), page, limit, total);
  }

  /** Drives the "Active order" strip on Home and the live tracking screen. */
  /** Daily Bhoj Fit streak: days on which the customer placed an order containing a Fit meal. */
  async fitStreak(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        userId,
        status: { notIn: [OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED] },
        items: {
          some: {
            meal: {
              goalTags: {
                hasSome: [
                  GoalTag.HIGH_PROTEIN,
                  GoalTag.LOW_CALORIE,
                  GoalTag.WEIGHT_LOSS,
                  GoalTag.MUSCLE_GAIN,
                  GoalTag.HEALTHY_LIFESTYLE,
                ],
              },
            },
          },
        },
      },
      select: { placedAt: true, createdAt: true },
    });
    return buildFitStreak(orders.map((order) => order.placedAt ?? order.createdAt));
  }

  async findActive(userId: string) {
    const rows = await this.prisma.order.findMany({
      where: { userId, status: { in: CUSTOMER_ACTIVE_STATUSES } },
      include: ORDER_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toOrderDetail(r));
  }

  async findOne(userId: string, orderId: string) {
    const order = await this.getOwnedOrder(userId, orderId);
    return this.toOrderDetail(order);
  }

  async getTracking(userId: string, orderId: string) {
    const order = await this.getOwnedOrder(userId, orderId);
    const detail = this.toOrderDetail(order);
    // A narrow slice of the order detail — this endpoint is polled every ~15s,
    // so it deliberately omits the items and bill the tracking screen already
    // holds from GET /orders/:id.
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      statusLabel: detail.statusLabel,
      canCancel: detail.canCancel,
      tracking: detail.tracking,
      eta: detail.eta,
      refund: detail.refund,
      slot: detail.slot,
      pricing: { totalAmount: order.totalAmount, tipAmount: order.tipAmount },
      paymentStatus: order.paymentStatus,
      kitchen: detail.kitchen,
      deliveryPartner: detail.deliveryPartner,
      support: detail.support,
      hasUnreadKitchenMessages: await this.orderMessagesService.hasUnreadKitchenMessages(order.id),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // MUTATE
  // ──────────────────────────────────────────────────────────────────────────

  async cancel(userId: string, orderId: string, dto: CancelOrderDto) {
    const order = await this.getOwnedOrder(userId, orderId);

    if (!CUSTOMER_CANCELLABLE.includes(order.status)) {
      throw new BadRequestException(
        'This order can no longer be cancelled — the kitchen has already started preparing it. Please contact support.',
      );
    }

    const reason = dto.reason ?? 'Cancelled by customer';
    const updated = await this.prisma.$transaction(async (tx) => {
      // Atomic claim: two concurrent cancels must not both refund the wallet/coins.
      // Claim from the SAME side of the payment line we read the order on: settleCancellation() decides
      // whether coupon/coins were consumed from `order.status`, so a cancel that raced a confirmPayment
      // (PENDING_PAYMENT -> PLACED) must fail rather than skip releasing what that payment consumed.
      const claimed = await tx.order.updateMany({
        where: {
          id: orderId,
          status: order.status === OrderStatus.PENDING_PAYMENT
            ? OrderStatus.PENDING_PAYMENT
            : { in: CUSTOMER_CANCELLABLE.filter((s) => s !== OrderStatus.PENDING_PAYMENT) },
        },
        data: { status: OrderStatus.CANCELLED },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This order can no longer be cancelled');
      }
      const row = await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: reason,
          ...(order.paymentStatus === PaymentStatus.PAID && { paymentStatus: PaymentStatus.REFUNDED }),
          events: { create: { status: OrderStatus.CANCELLED, note: reason } },
        },
        include: ORDER_INCLUDE,
      });
      await this.settleCancellation(tx, order);
      return row;
    });

    // The kitchen only needs to hear about it if it had already received the order.
    if (order.status !== OrderStatus.PENDING_PAYMENT) await this.notifyKitchenCancelled(order, 'the customer');
    return this.toOrderDetail(updated);
  }

  /**
   * Cancels orders abandoned in PENDING_PAYMENT for longer than `olderThanMinutes`.
   * Same settlement path as a customer cancel (`settleCancellation`); for these
   * orders nothing was reserved yet (coupon use, coins and stock are only taken
   * once an order leaves PENDING_PAYMENT) so that is a no-op today, but any
   * future hold is released in one place. Each order is claimed atomically
   * (status PENDING_PAYMENT -> CANCELLED), so overlapping runs, other
   * instances, or a racing confirmPayment can never double-process one.
   */
  async cancelAbandonedUnpaidOrders(olderThanMinutes = 30, batch = 100): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
    const stale = await this.prisma.order.findMany({
      where: { status: OrderStatus.PENDING_PAYMENT, createdAt: { lt: cutoff } },
      select: {
        id: true, userId: true, orderNumber: true, status: true, paymentMethod: true,
        paymentStatus: true, totalAmount: true, coinsRedeemed: true, couponCode: true,
      },
      orderBy: { createdAt: 'asc' },
      take: batch,
    });
    let cancelled = 0;
    for (const order of stale) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.order.updateMany({
            where: { id: order.id, status: OrderStatus.PENDING_PAYMENT },
            data: {
              status: OrderStatus.CANCELLED,
              cancelledAt: new Date(),
              cancelReason: 'Payment not completed in time',
              ...(order.paymentStatus !== PaymentStatus.PAID && { paymentStatus: PaymentStatus.FAILED }),
            },
          });
          if (claimed.count === 0) return false;
          await tx.orderStatusEvent.create({
            data: { orderId: order.id, status: OrderStatus.CANCELLED, note: 'Payment not completed in time' },
          });
          await this.settleCancellation(tx, order);
          return true;
        });
        if (done) cancelled += 1;
      } catch (err) {
        this.logger.error(`Failed to cancel abandoned order ${order.id}: ${err}`);
      }
    }
    if (cancelled) this.logger.log(`Cancelled ${cancelled} abandoned unpaid order(s)`);
    return cancelled;
  }

  /**
   * Advances an order along the pipeline. Today it backs the ops tooling and
   * the dev simulator; the vendor dashboard will call it in Phase 2.
   */
  async advanceStatus(orderId: string, next: OrderStatus, note?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found');

    if (!ALLOWED_TRANSITIONS[order.status].includes(next)) {
      throw new BadRequestException(`Cannot move an order from ${order.status} to ${next}`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.order.updateMany({
        where: { id: orderId, status: order.status },
        data: { status: next },
      });
      if (claimed.count === 0) {
        throw new ConflictException('The order status changed — please refresh and try again');
      }
      const row = await tx.order.update({
        where: { id: orderId },
        data: {
          status: next,
          ...(next === OrderStatus.ACCEPTED && { acceptedAt: new Date() }),
          ...(next === OrderStatus.DELIVERED && {
            deliveredAt: new Date(),
            paymentStatus: PaymentStatus.PAID,
          }),
          ...(next === OrderStatus.CANCELLED && {
            cancelledAt: new Date(),
            cancelReason: note ?? 'Cancelled by the kitchen',
            ...(order.paymentStatus === PaymentStatus.PAID && { paymentStatus: PaymentStatus.REFUNDED }),
          }),
          events: { create: { status: next, note } },
        },
        include: ORDER_INCLUDE,
      });
      if (next === OrderStatus.CANCELLED) await this.settleCancellation(tx, order);
      return row;
    });

    this.pushOrderStatus(updated, note ?? null);
    return this.toOrderDetail(updated);
  }

  /**
   * Owner-admin cancel. Unlike the customer path this works from any
   * non-terminal status (incl. PREPARING / OUT_FOR_DELIVERY). Same atomic claim
   * and the same `settleCancellation` (wallet refund, coupon slot, coins).
   * `refund=false` skips the wallet money refund (coupon/coins are still released)
   * and leaves paymentStatus untouched so the money trail stays honest.
   */
  async adminCancel(orderId: string, reason: string, refund: boolean) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED) {
      throw new ConflictException(`Order is already ${order.status}`);
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.order.updateMany({
        where: { id: orderId, status: order.status },
        data: { status: OrderStatus.CANCELLED },
      });
      if (claimed.count === 0) throw new ConflictException('The order status changed — please refresh and try again');
      await tx.order.update({
        where: { id: orderId },
        data: {
          cancelledAt: new Date(),
          cancelReason: reason,
          ...(refund && order.paymentStatus === PaymentStatus.PAID && { paymentStatus: PaymentStatus.REFUNDED }),
          events: { create: { status: OrderStatus.CANCELLED, note: `[Admin] ${reason}` } },
        },
      });
      await this.settleCancellation(tx, order, { skipWalletRefund: !refund });
    });
    this.pushOrderStatus({ ...order, kitchen: await this.kitchenName(order.kitchenId) }, reason, OrderStatus.CANCELLED);
    // Customer sees the cancel + wallet credit in their notification feed (derived from the order event and wallet txn).
    // The kitchen gets an explicit in-app notification; best-effort, never fails the cancel.
    try {
      const kitchen = await this.prisma.kitchen.findUnique({ where: { id: order.kitchenId }, select: { accountId: true } });
      if (kitchen?.accountId) {
        await this.notificationsService.create(
          kitchen.accountId, NotificationCategory.ORDER, 'Order cancelled by FreshBhoj',
          `Order #${order.orderNumber} was cancelled by FreshBhoj support: ${reason}`.slice(0, 300),
          { orderId: order.id },
        );
      }
    } catch (err) {
      this.logger.error(`Failed to notify kitchen of admin cancel ${order.id}: ${err}`);
    }
    return { previousStatus: order.status };
  }

  /**
   * One-tap reorder: rebuilds the cart from a past order, skipping anything the
   * kitchen has since removed and reporting exactly what was dropped.
   */
  async reorder(userId: string, orderId: string) {
    const order = await this.getOwnedOrder(userId, orderId);

    const mealIds = order.items.map((i) => i.mealId).filter((id): id is string => Boolean(id));
    const meals = await this.prisma.meal.findMany({
      where: { id: { in: mealIds }, isAvailable: true, kitchen: demoKitchenWhere() },
      select: {
        id: true,
        kitchenId: true,
        customizationGroups: {
          select: { options: { where: { isAvailable: true }, select: { id: true } } },
        },
      },
    });
    const availableIds = new Set(meals.map((m) => m.id));

    // Add-ons the kitchen has since retired would fail validation and sink the
    // whole reorder, so each line is intersected with what the meal still offers.
    const validOptionsByMeal = new Map(
      meals.map((meal) => [
        meal.id,
        new Set(meal.customizationGroups.flatMap((group) => group.options.map((o) => o.id))),
      ]),
    );

    const addable = order.items.filter((i) => i.mealId && availableIds.has(i.mealId));
    const skipped = order.items.filter((i) => !i.mealId || !availableIds.has(i.mealId));

    if (!addable.length) {
      throw new BadRequestException('None of the items from this order are available right now');
    }

    // Reordering always starts a clean cart — mixing kitchens isn't allowed.
    await this.cartService.clear(userId);

    for (const item of addable) {
      const stillOffered = validOptionsByMeal.get(item.mealId as string) ?? new Set<string>();
      const customizationIds = Array.isArray(item.customizations)
        ? (item.customizations as any[])
            .map((c) => c?.id)
            .filter((id): id is string => Boolean(id) && stillOffered.has(id))
        : [];

      await this.cartService.addItem(userId, {
        mealId: item.mealId as string,
        quantity: item.quantity,
        customizationIds,
        specialInstructions: item.specialInstructions ?? undefined,
        replaceCart: true,
      });
    }

    const cart = await this.cartService.getCart(userId);

    return {
      cart,
      addedCount: addable.length,
      skippedItems: skipped.map((i) => i.name),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // SCHEDULED ORDERS — slot picker + promotion job
  // ──────────────────────────────────────────────────────────────────────────

  /** The slot grid for a kitchen (same validation as placement), so web and app render identical choices. */
  async getScheduleSlots(kitchenId: string) {
    const kitchen = await this.prisma.kitchen.findFirst({
      where: { id: kitchenId, ...activeKitchenWhere() },
      select: {
        id: true, name: true, prepTimeMins: true, opensAt: true, closesAt: true, isAcceptingOrders: true,
        operatingHours: { select: { dayOfWeek: true, isClosed: true, session1Start: true, session1End: true, session2Start: true, session2End: true } },
      },
    });
    if (!kitchen) throw new NotFoundException('Kitchen not found');
    const now = new Date();
    const maxDays = getCheckoutLimit('scheduleMaxDays');
    const from = getIstTodayDateOnly(now);
    const overrides = await this.prisma.kitchenHolidayOverride.findMany({
      where: { kitchenId, date: { gte: from, lte: new Date(from.getTime() + (maxDays + 2) * 86_400_000) } },
      select: { date: true, isClosed: true, session1Start: true, session1End: true, session2Start: true, session2End: true },
    });
    // `@db.Date` rows read back one calendar day early (see closures.ts), so map them via holidayRowCalendarDay.
    const byDate = new Map(overrides.map((o) => [formatCalendarDay(holidayRowCalendarDay(o.date)), o]));
    const days = kitchen.isAcceptingOrders
      ? buildSlotDays({
          now,
          prepTimeMins: kitchen.prepTimeMins,
          schedule: { opensAt: kitchen.opensAt, closesAt: kitchen.closesAt, operatingHours: kitchen.operatingHours },
          overrideFor: (dayKey) => byDate.get(dayKey) ?? null,
        })
      : [];
    return {
      kitchenId: kitchen.id,
      minLeadMins: kitchen.prepTimeMins + getCheckoutLimit('scheduleBufferMins'),
      maxDaysAhead: maxDays,
      stepMins: 30,
      timezone: 'Asia/Kolkata',
      days,
    };
  }

  private lastOnDemandPromotion = 0;

  /**
   * Serverless has no long-lived timer and the free Vercel plan only allows a daily cron, so due scheduled orders are
   * also released when somebody is actually looking at orders (kitchen queue, customer's active orders). At most once
   * a minute per instance, and it never fails the request it piggybacks on.
   */
  async promoteDueOnDemand(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.ORDER_CLEANUP_DISABLED === 'true') return;
    if (Date.now() - this.lastOnDemandPromotion < 60_000) return;
    this.lastOnDemandPromotion = Date.now();
    try {
      await this.promoteDueScheduledOrders({ batch: 20 });
    } catch (err) {
      this.logger.error(`On-demand scheduled-order promotion failed: ${err}`);
    }
  }

  /**
   * Releases SCHEDULED orders whose slot is within the lead window (config `orders.schedulePromoteLeadMins`) into
   * the kitchen's active queue (SCHEDULED -> PLACED). Idempotent and race-safe: each order is claimed with an atomic
   * status update, so overlapping runs / instances / a racing customer cancel act on it exactly once.
   *
   * Re-validation at promotion (the rule): the order was priced and the coupon slot reserved when it was placed, so
   * the price is NOT re-computed. It is cancelled (full refund, coupon slot and coins released, customer told why) when
   *  - the kitchen can no longer serve it (suspended, not accepting orders, or closed that whole day by a holiday override), or
   *  - its coupon was deactivated / expired / no longer belongs to this kitchen before release.
   * Never silently charges a different amount.
   */
  async promoteDueScheduledOrders(opts: { now?: Date; batch?: number } = {}) {
    const now = opts.now ?? new Date();
    const horizon = new Date(now.getTime() + getCheckoutLimit('schedulePromoteLeadMins') * 60_000);
    const due = await this.prisma.order.findMany({
      where: { status: OrderStatus.SCHEDULED, scheduledFor: { lte: horizon } },
      select: {
        id: true, userId: true, orderNumber: true, status: true, paymentMethod: true, paymentStatus: true, totalAmount: true,
        coinsRedeemed: true, couponCode: true, kitchenId: true, scheduledFor: true,
        kitchen: { select: { id: true, status: true, isDemo: true, isAcceptingOrders: true, accountId: true } },
      },
      orderBy: { scheduledFor: 'asc' },
      take: opts.batch ?? 100,
    });
    const result = { checked: due.length, promoted: 0, cancelled: 0, skipped: 0 };
    for (const order of due) {
      try {
        const outcome = await this.promoteOne(order, now);
        result[outcome] += 1;
      } catch (err) {
        result.skipped += 1;
        this.logger.error(`Failed to promote scheduled order ${order.id}: ${err}`);
      }
    }
    if (result.promoted || result.cancelled) this.logger.log(`Scheduled orders: ${result.promoted} released, ${result.cancelled} cancelled`);
    return result;
  }

  private async promoteOne(
    order: { id: string; userId: string; orderNumber: string; status: OrderStatus; paymentMethod: PaymentMethod; paymentStatus: PaymentStatus; totalAmount: number; coinsRedeemed: number; couponCode: string | null; kitchenId: string; scheduledFor: Date | null; kitchen: { id: string; status: string; isDemo: boolean; isAcceptingOrders: boolean; accountId: string | null } },
    now: Date,
  ): Promise<'promoted' | 'cancelled' | 'skipped'> {
    let problem: string | null = null;
    if (!isKitchenCustomerVisible(order.kitchen) || !order.kitchen.isAcceptingOrders) {
      problem = 'The kitchen is not able to take orders at your scheduled time';
    } else if (order.scheduledFor) {
      const closed = await this.prisma.kitchenHolidayOverride.findFirst({
        where: { kitchenId: order.kitchenId, date: getIstTodayDateOnly(order.scheduledFor), isClosed: true }, select: { id: true },
      });
      if (closed) problem = 'The kitchen is closed on your scheduled day';
    }
    if (!problem && order.couponCode) {
      const c = await this.prisma.coupon.findUnique({ where: { code: order.couponCode }, select: { isActive: true, validTill: true, kitchenId: true } });
      if (!c || !c.isActive || c.validTill < now || (c.kitchenId && c.kitchenId !== order.kitchenId)) {
        problem = `Coupon ${order.couponCode} is no longer valid`;
      }
    }

    if (problem) {
      const reason = `${problem}. Your order was cancelled and you have been refunded in full.`;
      const done = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.order.updateMany({ where: { id: order.id, status: OrderStatus.SCHEDULED }, data: { status: OrderStatus.CANCELLED } });
        if (claimed.count === 0) return false;
        await tx.order.update({
          where: { id: order.id },
          data: {
            cancelledAt: now,
            cancelReason: reason,
            ...(order.paymentStatus === PaymentStatus.PAID && { paymentStatus: PaymentStatus.REFUNDED }),
            events: { create: { status: OrderStatus.CANCELLED, note: reason } },
          },
        });
        await this.settleCancellation(tx, order);
        return true;
      });
      return done ? 'cancelled' : 'skipped';
    }

    const released = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.order.updateMany({
        where: { id: order.id, status: OrderStatus.SCHEDULED },
        data: { status: OrderStatus.PLACED, placedAt: now, scheduledPromotedAt: now },
      });
      if (claimed.count === 0) return false;
      await tx.orderStatusEvent.create({ data: { orderId: order.id, status: OrderStatus.PLACED, note: 'Your scheduled order was sent to the kitchen' } });
      return true;
    });
    if (!released) return 'skipped';
    await this.notifyKitchenNewOrder({ id: order.id, orderNumber: order.orderNumber, totalAmount: order.totalAmount, kitchenId: order.kitchenId });
    return 'promoted';
  }

  /** Heads-up to the kitchen that a future order is booked (best-effort, never fails the placement). */
  private async notifyKitchenScheduled(order: { id: string; orderNumber: string; kitchenId: string; scheduledFor: Date | null }) {
    try {
      const kitchen = await this.prisma.kitchen.findUnique({ where: { id: order.kitchenId }, select: { accountId: true } });
      if (!kitchen?.accountId || !order.scheduledFor) return;
      await this.notificationsService.create(
        kitchen.accountId, NotificationCategory.ORDER, 'New scheduled order',
        `Order #${order.orderNumber} is booked for ${istDayLabel(order.scheduledFor)}, ${istTimeLabel(order.scheduledFor)}. It will appear in your queue shortly before then.`,
        { orderId: order.id },
      );
    } catch (err) {
      this.logger.error(`Failed to notify kitchen of scheduled order ${order.id}: ${err}`);
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // MAPPERS
  // ──────────────────────────────────────────────────────────────────────────

  private toOrderCard(order: OrderRow) {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      statusLabel: this.statusLabel(order.status),
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      totalAmount: order.totalAmount,
      itemCount: order.items.reduce((sum, i) => sum + i.quantity, 0),
      thumbnails: order.items.map((i) => i.imageUrl).filter(Boolean).slice(0, 3),
      itemSummary: order.items.map((i) => `${i.quantity}× ${i.name}`).join(', '),
      kitchen: { ...order.kitchen, rating: ratingOrNull(order.kitchen.rating) },
      placedAt: order.placedAt ?? order.createdAt,
      deliveredAt: order.deliveredAt,
      isActive: CUSTOMER_ACTIVE_STATUSES.includes(order.status),
      canReorder: order.status === OrderStatus.DELIVERED,
      isRated: order.reviews.length > 0,
      createdAt: order.createdAt,
    };
  }

  private toOrderDetail(order: OrderRow) {
    return {
      ...this.toOrderCard(order),
      items: order.items.map((i) => ({
        id: i.id,
        mealId: i.mealId,
        name: i.name,
        image: i.imageUrl,
        unitPrice: i.unitPrice,
        quantity: i.quantity,
        lineTotal: i.lineTotal,
        customizations: i.customizations,
        specialInstructions: i.specialInstructions,
      })),
      pricing: {
        itemsTotal: order.itemsTotal,
        deliveryFee: order.deliveryFee,
        taxes: order.taxes,
        discount: order.discount,
        couponDiscount: order.discount - order.coinsRedeemed,
        coinsRedeemed: order.coinsRedeemed,
        coinDiscount: order.coinsRedeemed,
        tipAmount: order.tipAmount,
        totalAmount: order.totalAmount,
        couponCode: order.couponCode,
      },
      address: order.addressSnapshot,
      orderNotes: order.orderNotes,
      slot: {
        type: order.slotType,
        scheduledFor: order.scheduledFor,
      },
      eta: this.buildEta(order),
      tracking: this.buildTracking(order),
      refund: this.buildRefund(order),
      deliveryPartner: order.deliveryPartner,
      cancelReason: order.cancelReason,
      canCancel: CUSTOMER_CANCELLABLE.includes(order.status),
      support: {
        whatsapp: getSupportWhatsapp(),
        kitchenPhone: order.kitchen.contactPhone,
      },
    };
  }

  /**
   * Pre-computed stepper + timeline so the tracking screen is a pure render. Scheduled orders get a leading
   * "Scheduled" step. A cancelled order keeps the steps it actually reached (from its events) and appends a
   * cancelled entry, so the history stays readable.
   */
  private buildTracking(order: OrderRow) {
    const eventAt = new Map<OrderStatus, Date>();
    for (const e of order.events) if (!eventAt.has(e.status)) eventAt.set(e.status, e.createdAt);
    const isScheduledOrder = order.slotType === DeliverySlotType.SCHEDULED;
    const baseSteps = isScheduledOrder
      ? [{ status: OrderStatus.SCHEDULED, label: 'Scheduled', description: order.scheduledFor ? `Reserved for ${istDayLabel(order.scheduledFor)}, ${istTimeLabel(order.scheduledFor)}` : 'Reserved for your chosen time' }, ...TRACKING_STEPS]
      : TRACKING_STEPS;
    const timeline = order.events.map((e) => ({
      status: e.status,
      label: this.statusLabel(e.status),
      note: e.note,
      at: e.createdAt,
    }));

    if (order.status === OrderStatus.CANCELLED) {
      return {
        isCancelled: true,
        currentIndex: -1,
        cancelledAt: order.cancelledAt ?? eventAt.get(OrderStatus.CANCELLED) ?? null,
        steps: baseSteps.map((step) => ({ ...step, isDone: eventAt.has(step.status), isCurrent: false, at: eventAt.get(step.status) ?? null })),
        timeline,
      };
    }

    const currentIndex = baseSteps.findIndex((s) => s.status === order.status);
    return {
      isCancelled: false,
      currentIndex,
      cancelledAt: null,
      steps: baseSteps.map((step, index) => ({
        ...step,
        isDone: currentIndex >= 0 && index < currentIndex,
        isCurrent: index === currentIndex,
        at: eventAt.get(step.status) ?? null,
      })),
      timeline,
    };
  }

  /** What happened to the customer's money after a cancel, in plain words. */
  private buildRefund(order: OrderRow) {
    if (order.status !== OrderStatus.CANCELLED) return null;
    if (order.paymentStatus === PaymentStatus.REFUNDED) {
      return {
        state: 'REFUNDED',
        amount: order.totalAmount,
        label: order.paymentMethod === PaymentMethod.WALLET
          ? `₹${order.totalAmount} was refunded to your FreshBhoj wallet`
          : `₹${order.totalAmount} will be refunded to your original payment method`,
      };
    }
    if (order.paymentStatus === PaymentStatus.PAID) {
      return { state: 'PENDING', amount: order.totalAmount, label: 'Your refund is being processed by FreshBhoj support' };
    }
    return { state: 'NONE', amount: 0, label: 'No payment was taken for this order' };
  }

  private buildEta(order: OrderRow) {
    const now = Date.now();
    const isScheduledOrder = order.slotType === DeliverySlotType.SCHEDULED && !!order.scheduledFor;
    const from = order.placedAt ?? order.createdAt;
    // Scheduled orders are due at their slot; instant orders at placement + prep time + delivery buffer (etaMinutes).
    const expectedAt = isScheduledOrder ? (order.scheduledFor as Date) : new Date(from.getTime() + order.etaMinutes * 60_000);
    const minutesRemaining = Math.max(Math.ceil((expectedAt.getTime() - now) / 60_000), 0);
    const terminal = order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED;
    const prepTimeMins = Math.max(order.etaMinutes - 15, 0);

    let text: string;
    if (order.status === OrderStatus.DELIVERED) text = order.deliveredAt ? `Delivered at ${istTimeLabel(order.deliveredAt)}` : 'Delivered';
    else if (order.status === OrderStatus.CANCELLED) text = 'Order cancelled';
    else if (order.status === OrderStatus.PENDING_PAYMENT) text = 'Waiting for payment';
    else if (isScheduledOrder) text = `Arriving ${istDayLabel(expectedAt)}, around ${istTimeLabel(expectedAt)}`;
    else if (order.status === OrderStatus.OUT_FOR_DELIVERY) text = minutesRemaining > 0 ? `Arriving by ${istTimeLabel(expectedAt)}` : 'Arriving any moment';
    else text = minutesRemaining > 0 ? `Estimated delivery by ${istTimeLabel(expectedAt)} (about ${prepTimeMins} min to prepare)` : 'Running a little late - the kitchen is on it';

    return {
      etaMinutes: order.etaMinutes,
      expectedAt,
      minutesRemaining: terminal ? 0 : minutesRemaining,
      text,
      // The app shows a range ("12–18 mins"), not a single number it can miss.
      rangeLabel:
        order.status === OrderStatus.DELIVERED
          ? 'Delivered'
          : order.status === OrderStatus.CANCELLED
            ? 'Cancelled'
            : isScheduledOrder || order.status === OrderStatus.SCHEDULED
              ? `${istDayLabel(expectedAt)}, ${istTimeLabel(expectedAt)}`
              : `${Math.max(minutesRemaining - 3, 1)}–${minutesRemaining + 3} mins`,
    };
  }

  private statusLabel(status: OrderStatus): string {
    const labels: Record<OrderStatus, string> = {
      [OrderStatus.PENDING_PAYMENT]: 'Awaiting payment',
      [OrderStatus.SCHEDULED]: 'Scheduled',
      [OrderStatus.PLACED]: 'Order placed',
      [OrderStatus.ACCEPTED]: 'Accepted',
      [OrderStatus.PREPARING]: 'Preparing',
      [OrderStatus.OUT_FOR_DELIVERY]: 'Out for delivery',
      [OrderStatus.DELIVERED]: 'Delivered',
      [OrderStatus.CANCELLED]: 'Cancelled',
    };
    return labels[status];
  }

  /**
   * Gives back what a cancelled order already took: a wallet-funded charge
   * returns to the wallet, and any FreshBhoj Coins that were spent come back.
   * Coins are only spent once an order leaves PENDING_PAYMENT, so an order that
   * never got that far has nothing to return. Runs inside the caller's
   * transaction so the status change and the refund commit together.
   */
  async settleCancellation(
    tx: Prisma.TransactionClient,
    order: { id: string; userId: string; orderNumber: string; status: OrderStatus; paymentMethod: PaymentMethod; paymentStatus: PaymentStatus; totalAmount: number; coinsRedeemed: number; couponCode?: string | null },
    opts: { skipWalletRefund?: boolean } = {},
  ) {
    if (!opts.skipWalletRefund && order.paymentMethod === PaymentMethod.WALLET && order.paymentStatus === PaymentStatus.PAID) {
      await this.customerWalletService.credit(order.userId, order.totalAmount, 'REFUND', {
        referenceId: order.id,
        description: `Refund for cancelled order #${order.orderNumber}`,
        tx,
      });
    }
    // The coupon slot is only consumed once an order leaves PENDING_PAYMENT.
    if (order.couponCode && order.status !== OrderStatus.PENDING_PAYMENT) {
      await tx.coupon.updateMany({
        where: { code: order.couponCode, usedCount: { gt: 0 } },
        data: { usedCount: { decrement: 1 } },
      });
    }
    if (order.coinsRedeemed > 0 && order.status !== OrderStatus.PENDING_PAYMENT) {
      await tx.user.update({
        where: { id: order.userId },
        data: { coinsBalance: { increment: order.coinsRedeemed } },
      });
      await tx.coinTransaction.create({
        data: { userId: order.userId, amount: order.coinsRedeemed, reason: CoinTransactionReason.ORDER_REFUND },
      });
    }
  }

  /**
   * Consumes one coupon use inside the order transaction. A per-(user, coupon)
   * transaction-scoped advisory lock serialises concurrent orders of the same
   * user with the same coupon, so the per-user limit (re-counted here, after the
   * lock) cannot be exceeded by two racing requests. The global `usageLimit`
   * is enforced by a conditional increment. Throws -> the whole order rolls back.
   */
  private async consumeCouponInTx(tx: Prisma.TransactionClient, userId: string, orderId: string, code: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`coupon:${userId}:${code}`}, 0))`;
    const coupon = await tx.coupon.findUnique({ where: { code }, select: { perUserLimit: true } });
    if (coupon && coupon.perUserLimit > 0) {
      const usedByUser = await tx.order.count({
        where: {
          userId,
          couponCode: code,
          id: { not: orderId },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.PENDING_PAYMENT] },
        },
      });
      if (usedByUser >= coupon.perUserLimit) {
        throw this.couponUnavailable('You have already used this coupon');
      }
    }
    const bumped = await tx.$executeRaw`
      UPDATE "coupons" SET "usedCount" = "usedCount" + 1
      WHERE "code" = ${code} AND ("usageLimit" IS NULL OR "usedCount" < "usageLimit")`;
    if (bumped === 0) throw this.couponUnavailable('This coupon has been fully redeemed');
  }

  private couponUnavailable(reason?: string) {
    return new ConflictException({
      message: 'This coupon is no longer available. Your cart has been updated.',
      code: 'COUPON_UNAVAILABLE',
      reason: reason ?? null,
    });
  }

  private async dropCartCoupon(cartId: string) {
    await this.prisma.cart.update({ where: { id: cartId }, data: { couponCode: null } });
  }

  /**
   * Actually spends coins — called once payment is certain (COD placement, or
   * a successful `confirmPayment`), never at order creation, so a failed or
   * abandoned payment never touches the balance. The conditional update guards
   * against the balance having changed since the order's `coinsRedeemed` was
   * fixed, rather than ever letting it go negative.
   */
  private async debitCoins(tx: Prisma.TransactionClient, userId: string, amount: number) {
    const debited = await tx.user.updateMany({
      where: { id: userId, coinsBalance: { gte: amount } },
      data: { coinsBalance: { decrement: amount } },
    });
    if (debited.count === 0) {
      throw new ConflictException(
        'Your FreshBhoj Coins balance changed — please review your cart and try again',
      );
    }
    await tx.coinTransaction.create({
      data: { userId, amount: -amount, reason: CoinTransactionReason.ORDER_REDEMPTION },
    });
  }

  /**
   * Best-effort in-app notification to the kitchen the moment an order goes
   * PLACED. Never allowed to break order placement/payment — a notification
   * failure is logged and swallowed, not surfaced to the customer.
   */
  private async notifyKitchenNewOrder(order: Pick<OrderRow, 'id' | 'orderNumber' | 'totalAmount' | 'kitchenId'>) {
    try {
      const kitchen = await this.prisma.kitchen.findUnique({
        where: { id: order.kitchenId },
        select: { accountId: true },
      });
      if (!kitchen?.accountId) return;
      await this.notificationsService.createOrderNotification(kitchen.accountId, order);
    } catch (err) {
      this.logger.error(`Failed to notify kitchen of new order ${order.id}: ${err}`);
    }
  }

  /** Fire-and-forget push to the customer for an order status change (respects their order-update preference). */
  private pushOrderStatus(
    order: { id: string; userId: string; orderNumber: string; status: OrderStatus; kitchen?: { name: string } | null },
    note: string | null,
    status: OrderStatus = order.status,
  ) {
    const copy = orderStatusCopy(status, order.orderNumber, order.kitchen?.name ?? 'The kitchen', note);
    this.push.notifyUser(order.userId, 'ORDER', {
      ...copy,
      deepLink: `/orders/${order.id}`,
      data: { type: 'ORDER_STATUS', orderId: order.id, status },
    });
  }

  private async kitchenName(kitchenId: string) {
    const k = await this.prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { name: true } });
    return k ? { name: k.name } : null;
  }

  /** Best-effort in-app notification (and push) to the kitchen when an order it received is cancelled. */
  private async notifyKitchenCancelled(order: { id: string; orderNumber: string; kitchenId: string }, by: string) {
    try {
      const kitchen = await this.prisma.kitchen.findUnique({ where: { id: order.kitchenId }, select: { accountId: true } });
      if (!kitchen?.accountId) return;
      await this.notificationsService.create(
        kitchen.accountId,
        NotificationCategory.ORDER,
        'Order cancelled',
        `Order #${order.orderNumber} was cancelled by ${by}.`,
        { orderId: order.id },
      );
    } catch (err) {
      this.logger.error(`Failed to notify kitchen of cancelled order ${order.id}: ${err}`);
    }
  }

  private async getOwnedOrder(userId: string, orderId: string): Promise<OrderRow> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_INCLUDE,
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.userId !== userId) throw new ForbiddenException('This order does not belong to you');
    return order;
  }
}
