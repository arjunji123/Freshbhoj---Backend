import { demoKitchenWhere, isKitchenCustomerVisible } from '../../../common/utils/demo';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cart, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CouponsService } from '../../platform/coupons/coupons.service';
import { ReferralService } from '../../platform/referral/referral.service';
import { buildPriceBreakdown, PRICING } from '../../../common/utils/pricing';
import { getIstTodayDateOnly, isKitchenOpenNow } from '../../../common/utils/kitchen';
import { assertValidCustomizationSelection } from '../../../common/utils/customizations';
import { AddCartItemDto, UpdateCartItemDto } from './dto/cart.dto';

/**
 * A function, not a static const, because the kitchen's holiday override
 * needs *today's* date — re-evaluated fresh on every call, not cached at
 * module load.
 */
function cartItemInclude() {
  return Prisma.validator<Prisma.CartItemInclude>()({
    meal: {
      select: {
        id: true,
        name: true,
        images: true,
        price: true,
        mrp: true,
        foodType: true,
        calories: true,
        proteinG: true,
        isAvailable: true,
        kitchen: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            isVerified: true,
            prepTimeMins: true,
            opensAt: true,
            closesAt: true,
            isAcceptingOrders: true,
            status: true,
            isDemo: true,
            operatingHours: {
              select: {
                dayOfWeek: true,
                isClosed: true,
                session1Start: true,
                session1End: true,
                session2Start: true,
                session2End: true,
              },
            },
            holidayOverrides: {
              where: { date: getIstTodayDateOnly() },
              take: 1,
              select: {
                isClosed: true,
                session1Start: true,
                session1End: true,
                session2Start: true,
                session2End: true,
              },
            },
          },
        },
        customizationGroups: {
          select: {
            id: true,
            name: true,
            isRequired: true,
            minSelect: true,
            maxSelect: true,
            options: { select: { id: true, name: true, priceDelta: true, isAvailable: true } },
          },
        },
      },
    },
  });
}

type CartItemRow = Prisma.CartItemGetPayload<{ include: ReturnType<typeof cartItemInclude> }>;

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly couponsService: CouponsService,
    private readonly referralService: ReferralService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // READ
  // ──────────────────────────────────────────────────────────────────────────

  /** Full cart with live pricing. Safe to call on an empty cart. */
  async getCart(userId: string) {
    const cart = await this.ensureCart(userId);
    const items = await this.prisma.cartItem.findMany({
      where: { cartId: cart.id, meal: { kitchen: demoKitchenWhere() } },
      include: cartItemInclude(),
      orderBy: { createdAt: 'asc' },
    });

    return this.buildCartResponse(cart, items, userId);
  }

  /** Cheap badge count for the bottom nav / floating cart bar. */
  async getCount(userId: string) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      select: { items: { select: { quantity: true } } },
    });
    const itemCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
    return { itemCount, lineCount: cart?.items.length ?? 0 };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // WRITE
  // ──────────────────────────────────────────────────────────────────────────

  async addItem(userId: string, dto: AddCartItemDto) {
    const meal = await this.prisma.meal.findUnique({
      where: { id: dto.mealId },
      select: {
        id: true,
        kitchenId: true,
        isAvailable: true,
        kitchen: { select: { status: true, isDemo: true } },
        customizationGroups: {
          select: { id: true, name: true, isRequired: true, minSelect: true, maxSelect: true, options: { select: { id: true, isAvailable: true } } },
        },
      },
    });

    if (!meal) throw new NotFoundException('Meal not found');
    if (!meal.isAvailable || !isKitchenCustomerVisible(meal.kitchen)) throw new BadRequestException('This meal is not available right now');

    this.assertValidCustomizations(meal, dto.customizationIds ?? []);

    const cart = await this.ensureCart(userId);

    // One kitchen per cart, the standard Indian food-app rule. The app catches
    // the 409 and offers "Replace cart?" rather than silently dropping items.
    const existingKitchenId = await this.getCartKitchenId(cart.id);
    if (existingKitchenId && existingKitchenId !== meal.kitchenId) {
      if (!dto.replaceCart) {
        const existingKitchen = await this.prisma.kitchen.findUnique({
          where: { id: existingKitchenId },
          select: { id: true, name: true },
        });
        throw new ConflictException({
          message: `Your cart has items from ${existingKitchen?.name ?? 'another kitchen'}. Clear it to order from a new kitchen?`,
          code: 'CART_KITCHEN_CONFLICT',
          existingKitchen,
        });
      }
      await this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
      await this.prisma.cart.update({
        where: { id: cart.id },
        data: { couponCode: null, coinsToRedeem: 0, sourceStoryId: null, sourceReelId: null },
      });
    }

    const customizationIds = [...(dto.customizationIds ?? [])].sort();
    const quantity = dto.quantity ?? 1;

    // Same meal + same options + same note = one line with a bumped quantity.
    const duplicate = (
      await this.prisma.cartItem.findMany({
        where: { cartId: cart.id, mealId: meal.id },
      })
    ).find(
      (item) =>
        this.sameCustomizations(item.customizationIds, customizationIds) &&
        (item.specialInstructions ?? '') === (dto.specialInstructions ?? ''),
    );

    if (duplicate) {
      await this.prisma.cartItem.update({
        where: { id: duplicate.id },
        data: { quantity: Math.min(duplicate.quantity + quantity, 20) },
      });
    } else {
      await this.prisma.cartItem.create({
        data: {
          cartId: cart.id,
          mealId: meal.id,
          quantity,
          customizationIds,
          specialInstructions: dto.specialInstructions,
        },
      });
    }

    // Most-recent-story-wins: a customer who bounces between a couple of
    // shoppable stories before checking out gets attributed to whichever one
    // they actually acted on last. Same rule for reels, independently.
    // A reel only counts when it exists and belongs to the same kitchen as the dish: a forged or stale id must not
    // attribute orders to someone else's reel (it is silently ignored, the add-to-cart itself still succeeds).
    const sourceReelId = dto.sourceReelId
      ? ((await this.prisma.reel.findFirst({ where: { id: dto.sourceReelId, kitchenId: meal.kitchenId }, select: { id: true } }))?.id ?? null)
      : null;
    if (dto.sourceStoryId || sourceReelId) {
      await this.prisma.cart.update({
        where: { id: cart.id },
        data: {
          ...(dto.sourceStoryId && { sourceStoryId: dto.sourceStoryId }),
          ...(sourceReelId && { sourceReelId }),
        },
      });
    }

    return this.getCart(userId);
  }

  async updateItem(userId: string, itemId: string, dto: UpdateCartItemDto) {
    const cart = await this.ensureCart(userId);
    const item = await this.prisma.cartItem.findUnique({ where: { id: itemId } });

    if (!item || item.cartId !== cart.id) throw new NotFoundException('Cart item not found');

    if (dto.quantity === 0) {
      await this.prisma.cartItem.delete({ where: { id: itemId } });
    } else {
      await this.prisma.cartItem.update({
        where: { id: itemId },
        data: {
          quantity: dto.quantity,
          ...(dto.specialInstructions !== undefined && {
            specialInstructions: dto.specialInstructions,
          }),
        },
      });
    }

    return this.getCart(userId);
  }

  async removeItem(userId: string, itemId: string) {
    return this.updateItem(userId, itemId, { quantity: 0 });
  }

  async clear(userId: string) {
    const cart = await this.ensureCart(userId);
    await this.prisma.$transaction([
      this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } }),
      this.prisma.cart.update({
        where: { id: cart.id },
        data: { couponCode: null, coinsToRedeem: 0, sourceStoryId: null, sourceReelId: null },
      }),
    ]);
    return this.getCart(userId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // COUPONS
  // ──────────────────────────────────────────────────────────────────────────

  async applyCoupon(userId: string, code: string) {
    const { items, itemsTotal } = await this.computeItemsTotal(userId);
    // Throws with a human reason the app shows inline under the coupon field.
    await this.couponsService.apply(code.toUpperCase(), itemsTotal, userId, items[0]?.meal.kitchen.id ?? null);

    const cart = await this.ensureCart(userId);
    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponCode: code.toUpperCase() },
    });

    return this.getCart(userId);
  }

  async removeCoupon(userId: string) {
    const cart = await this.ensureCart(userId);
    await this.prisma.cart.update({ where: { id: cart.id }, data: { couponCode: null } });
    return this.getCart(userId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // COINS
  // ──────────────────────────────────────────────────────────────────────────

  /** Redeems as many coins as the cart currently qualifies for — a simple toggle, not a slider. */
  async applyCoins(userId: string) {
    const { itemsTotal } = await this.computeItemsTotal(userId);
    const evaluation = await this.referralService.evaluateRedemption(
      userId,
      itemsTotal,
      PRICING.MAX_REDEEMABLE_COINS,
    );

    if (evaluation.maxRedeemable <= 0) {
      throw new BadRequestException(
        !evaluation.eligible
          ? `Add items worth ₹${PRICING.COINS_MIN_ORDER_VALUE - itemsTotal} more to use your coins`
          : 'You have no FreshBhoj Coins to redeem',
      );
    }

    const cart = await this.ensureCart(userId);
    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { coinsToRedeem: evaluation.maxRedeemable },
    });

    return this.getCart(userId);
  }

  async removeCoins(userId: string) {
    const cart = await this.ensureCart(userId);
    await this.prisma.cart.update({ where: { id: cart.id }, data: { coinsToRedeem: 0 } });
    return this.getCart(userId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // SHARED WITH ORDERS
  // ──────────────────────────────────────────────────────────────────────────

  async ensureCart(userId: string): Promise<Cart> {
    // Upsert, not find-then-create — concurrent first requests would otherwise
    // hit the unique(userId) constraint and surface as a 500.
    try {
      return await this.prisma.cart.upsert({ where: { userId }, create: { userId }, update: {} });
    } catch (e) {
      // Prisma's upsert can still lose the race (P2002): the cart exists then, so read it.
      if ((e as { code?: string })?.code === 'P2002') {
        const existing = await this.prisma.cart.findUnique({ where: { userId } });
        if (existing) return existing;
      }
      throw e;
    }
  }

  async getDetailedItems(userId: string): Promise<CartItemRow[]> {
    const cart = await this.ensureCart(userId);
    return this.prisma.cartItem.findMany({
      where: { cartId: cart.id, meal: { kitchen: demoKitchenWhere() } },
      include: cartItemInclude(),
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Resolves each line's unit price including the options the user picked. */
  priceLine(item: CartItemRow) {
    const selected = item.meal.customizationGroups
      .flatMap((g) => g.options)
      .filter((o) => item.customizationIds.includes(o.id));

    const addOnTotal = selected.reduce((sum, o) => sum + o.priceDelta, 0);
    const unitPrice = item.meal.price + addOnTotal;

    return {
      selected,
      addOnTotal,
      unitPrice,
      lineTotal: unitPrice * item.quantity,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  private async computeItemsTotal(userId: string) {
    const items = await this.getDetailedItems(userId);
    const itemsTotal = items.reduce((sum, item) => sum + this.priceLine(item).lineTotal, 0);
    return { items, itemsTotal };
  }

  private async buildCartResponse(cart: Cart, items: CartItemRow[], userId: string) {
    const lines = items.map((item) => {
      const priced = this.priceLine(item);
      return {
        id: item.id,
        quantity: item.quantity,
        specialInstructions: item.specialInstructions,
        unitPrice: priced.unitPrice,
        lineTotal: priced.lineTotal,
        customizations: priced.selected.map((o) => ({
          id: o.id,
          name: o.name,
          priceDelta: o.priceDelta,
        })),
        meal: {
          id: item.meal.id,
          name: item.meal.name,
          image: item.meal.images[0] ?? null,
          basePrice: item.meal.price,
          mrp: item.meal.mrp,
          foodType: item.meal.foodType,
          calories: item.meal.calories,
          proteinG: item.meal.proteinG,
          isAvailable: item.meal.isAvailable,
        },
      };
    });

    const itemsTotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    const coupon = await this.couponsService.evaluate(cart.couponCode, itemsTotal, userId, items[0]?.meal.kitchen.id ?? null);
    const coins = await this.referralService.evaluateRedemption(userId, itemsTotal, cart.coinsToRedeem);
    const pricing = buildPriceBreakdown(itemsTotal, coupon.discount, coins.discount);

    const kitchenRow = items[0]?.meal.kitchen ?? null;
    const kitchen = kitchenRow
      ? {
          id: kitchenRow.id,
          name: kitchenRow.name,
          slug: kitchenRow.slug,
          logoUrl: kitchenRow.logoUrl,
          isVerified: kitchenRow.isVerified,
          prepTimeMins: kitchenRow.prepTimeMins,
          isOpenNow:
            kitchenRow.isAcceptingOrders &&
            isKitchenOpenNow({
              opensAt: kitchenRow.opensAt,
              closesAt: kitchenRow.closesAt,
              operatingHours: kitchenRow.operatingHours,
              holidayOverride: kitchenRow.holidayOverrides?.[0] ?? null,
            }),
        }
      : null;

    const unavailableItems = lines.filter((l) => !l.meal.isAvailable).map((l) => l.meal.name);

    return {
      id: cart.id,
      isEmpty: lines.length === 0,
      itemCount: lines.reduce((sum, l) => sum + l.quantity, 0),
      kitchen,
      items: lines,
      coupon: {
        code: coupon.valid ? coupon.code : null,
        title: coupon.title ?? null,
        discount: coupon.discount,
        /** Set when a previously-applied coupon stopped qualifying. */
        invalidReason: cart.couponCode && !coupon.valid ? coupon.reason : null,
      },
      coins: {
        balance: coins.balance,
        applied: coins.redeemed,
        discount: coins.discount,
        maxRedeemable: coins.maxRedeemable,
        minOrderValue: PRICING.COINS_MIN_ORDER_VALUE,
        maxPerOrder: PRICING.MAX_REDEEMABLE_COINS,
        /** Set when a previously-applied redemption stopped qualifying in full. */
        invalidReason: cart.coinsToRedeem > 0 ? coins.invalidReason : null,
      },
      pricing: {
        ...pricing,
        minOrderValue: PRICING.MIN_ORDER_VALUE,
        freeDeliveryAbove: PRICING.FREE_DELIVERY_ABOVE,
      },
      /** Everything blocking checkout, so the button state is a pure read. */
      checkout: {
        canCheckout:
          lines.length > 0 &&
          unavailableItems.length === 0 &&
          itemsTotal >= PRICING.MIN_ORDER_VALUE &&
          (kitchen?.isOpenNow ?? false),
        blockers: [
          ...(lines.length === 0 ? ['Your cart is empty'] : []),
          ...(unavailableItems.length
            ? [`${unavailableItems.join(', ')} is no longer available`]
            : []),
          ...(lines.length > 0 && itemsTotal < PRICING.MIN_ORDER_VALUE
            ? [`Minimum order value is ₹${PRICING.MIN_ORDER_VALUE}`]
            : []),
          ...(kitchen && !kitchen.isOpenNow ? [`${kitchen.name} is closed right now`] : []),
        ],
      },
      updatedAt: cart.updatedAt,
    };
  }

  private async getCartKitchenId(cartId: string): Promise<string | null> {
    const first = await this.prisma.cartItem.findFirst({
      where: { cartId },
      select: { meal: { select: { kitchenId: true } } },
    });
    return first?.meal.kitchenId ?? null;
  }

  private assertValidCustomizations(
    meal: { customizationGroups: { name?: string; isRequired?: boolean; minSelect?: number; maxSelect?: number; options: { id: string; isAvailable: boolean }[] }[] },
    customizationIds: string[],
  ) {
    assertValidCustomizationSelection(meal.customizationGroups, customizationIds);
  }

  /** placeOrder-time re-check of every cart line (a meal's groups may have changed since it was added). */
  assertCartLinesValid(items: CartItemRow[]) {
    for (const item of items) {
      assertValidCustomizationSelection(item.meal.customizationGroups, item.customizationIds, item.meal.name);
    }
  }

  private sameCustomizations(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    const sortedA = [...a].sort();
    return sortedA.every((id, i) => id === b[i]);
  }
}
