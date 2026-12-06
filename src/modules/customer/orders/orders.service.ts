import { demoKitchenWhere, isKitchenCustomerVisible } from '../../../common/utils/demo';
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
import { CustomerWalletService } from '../wallet/wallet.service';
import { buildPriceBreakdown, generateOrderNumber, PRICING } from '../../../common/utils/pricing';
import { isKitchenOpenNow } from '../../../common/utils/kitchen';
import { Paginated, paginate, toSkip } from '../../../common/dto/pagination.dto';
import {
  ACTIVE_STATUSES,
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
    const kitchenOpen = isKitchenOpenNow({
      opensAt: kitchen.opensAt,
      closesAt: kitchen.closesAt,
      operatingHours: kitchen.operatingHours,
      holidayOverride: kitchen.holidayOverrides?.[0] ?? null,
    });
    if (!isKitchenCustomerVisible(kitchen) || !kitchen.isAcceptingOrders || !kitchenOpen) {
      throw new BadRequestException(`${kitchen.name} is not accepting orders right now`);
    }

    const address = await this.addressesService.findOne(userId, dto.addressId);

    if (dto.slotType === DeliverySlotType.SCHEDULED && !dto.scheduledFor) {
      throw new BadRequestException('Pick a delivery time for a scheduled order');
    }
    if (dto.slotType === DeliverySlotType.SCHEDULED && dto.scheduledFor) {
      const lead = new Date(dto.scheduledFor).getTime() - Date.now();
      if (lead < 10 * 60_000) {
        throw new BadRequestException('That delivery time has passed — please pick a later slot');
      }
      if (lead > 7 * 24 * 60 * 60_000) {
        throw new BadRequestException('Scheduled orders can be placed up to 7 days ahead');
      }
    }

    // Required / min / max customisation groups must still hold at checkout.
    this.cartService.assertCartLinesValid(items);

    // Re-price server-side. Never trust totals computed on the device.
    const pricedLines = items.map((item) => ({ item, priced: this.cartService.priceLine(item) }));
    const itemsTotal = pricedLines.reduce((sum, l) => sum + l.priced.lineTotal, 0);

    if (itemsTotal < PRICING.MIN_ORDER_VALUE) {
      throw new BadRequestException(`Minimum order value is ₹${PRICING.MIN_ORDER_VALUE}`);
    }

    const cart = await this.cartService.ensureCart(userId);
    const coupon = await this.couponsService.evaluate(cart.couponCode, itemsTotal, userId);
    const coins = await this.referralService.evaluateRedemption(userId, itemsTotal, cart.coinsToRedeem);
    const pricing = buildPriceBreakdown(itemsTotal, coupon.discount, coins.discount);

    const paymentMethod = dto.paymentMethod ?? defaultPaymentMethod();
    assertPaymentMethodAllowed(paymentMethod);
    // COD skips the gateway and goes straight to PLACED (cash changes hands on
    // delivery); WALLET also goes straight to PLACED — the debit below *is*
    // the payment, there's no gateway round-trip to wait for. Everything else
    // waits for /confirm-payment before the kitchen ever sees the order.
    const isCod = paymentMethod === PaymentMethod.COD;
    const isWallet = paymentMethod === PaymentMethod.WALLET;
    const isImmediate = isCod || isWallet;
    const status = isImmediate ? OrderStatus.PLACED : OrderStatus.PENDING_PAYMENT;

    const order = await retryOnOrderNumberClash(() => this.prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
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
          couponCode: coupon.valid ? coupon.code : null,
          coinsRedeemed: coins.redeemed,
          sourceStoryId: cart.sourceStoryId,
          sourceReelId: cart.sourceReelId,
          paymentMethod,
          paymentStatus: isWallet ? PaymentStatus.PAID : isCod ? PaymentStatus.PENDING : PaymentStatus.PROCESSING,
          slotType: dto.slotType ?? DeliverySlotType.NOW,
          scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : null,
          orderNotes: dto.orderNotes,
          etaMinutes: kitchen.prepTimeMins + 15,
          placedAt: isImmediate ? new Date() : null,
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
                status: OrderStatus.PLACED,
                note: isWallet ? 'Order placed (paid via Wallet)' : 'Order placed (Cash on Delivery)',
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

    this.logger.log(`Order ${order.orderNumber} created for user ${userId} (${status})`);
    if (isImmediate) await this.notifyKitchenNewOrder(order);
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
      const claimed = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.PENDING_PAYMENT },
        data: { status: OrderStatus.PLACED },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This order is not awaiting payment');
      }
      const result = await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.PLACED,
          paymentStatus: PaymentStatus.PAID,
          paymentRef: dto.paymentRef,
          placedAt: new Date(),
          events: { create: { status: OrderStatus.PLACED, note: 'Payment successful' } },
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

    await this.notifyKitchenNewOrder(updated);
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
      where: { userId, status: { in: ACTIVE_STATUSES } },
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
      isActive: ACTIVE_STATUSES.includes(order.status),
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
      deliveryPartner: order.deliveryPartner,
      cancelReason: order.cancelReason,
      canCancel: CUSTOMER_CANCELLABLE.includes(order.status),
      support: {
        whatsapp: getSupportWhatsapp(),
        kitchenPhone: order.kitchen.contactPhone,
      },
    };
  }

  /** Pre-computed stepper so the tracking screen is a pure render. */
  private buildTracking(order: OrderRow) {
    if (order.status === OrderStatus.CANCELLED) {
      return {
        isCancelled: true,
        currentIndex: -1,
        steps: TRACKING_STEPS.map((step) => ({ ...step, isDone: false, isCurrent: false, at: null })),
      };
    }

    const eventAt = new Map(order.events.map((e) => [e.status, e.createdAt]));
    const currentIndex = TRACKING_STEPS.findIndex((s) => s.status === order.status);

    return {
      isCancelled: false,
      currentIndex,
      steps: TRACKING_STEPS.map((step, index) => ({
        ...step,
        isDone: currentIndex >= 0 && index < currentIndex,
        isCurrent: index === currentIndex,
        at: eventAt.get(step.status) ?? null,
      })),
    };
  }

  private buildEta(order: OrderRow) {
    const from = order.placedAt ?? order.createdAt;
    const expectedAt = new Date(from.getTime() + order.etaMinutes * 60_000);
    const minutesRemaining = Math.max(
      Math.ceil((expectedAt.getTime() - Date.now()) / 60_000),
      0,
    );

    return {
      etaMinutes: order.etaMinutes,
      expectedAt,
      minutesRemaining: order.status === OrderStatus.DELIVERED ? 0 : minutesRemaining,
      // The app shows a range ("12–18 mins"), not a single number it can miss.
      rangeLabel:
        order.status === OrderStatus.DELIVERED
          ? 'Delivered'
          : `${Math.max(minutesRemaining - 3, 1)}–${minutesRemaining + 3} mins`,
    };
  }

  private statusLabel(status: OrderStatus): string {
    const labels: Record<OrderStatus, string> = {
      [OrderStatus.PENDING_PAYMENT]: 'Awaiting payment',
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
        throw new ConflictException('You have already used this coupon');
      }
    }
    const bumped = await tx.$executeRaw`
      UPDATE "coupons" SET "usedCount" = "usedCount" + 1
      WHERE "code" = ${code} AND ("usageLimit" IS NULL OR "usedCount" < "usageLimit")`;
    if (bumped === 0) throw new ConflictException('This coupon has been fully redeemed');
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
