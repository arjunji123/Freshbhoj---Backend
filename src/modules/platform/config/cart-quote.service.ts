import { activeKitchenWhere } from '../../../common/utils/demo';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CouponsService } from '../coupons/coupons.service';
import { buildPriceBreakdown, PRICING } from '../../../common/utils/pricing';
import { getIstTodayDateOnly, isKitchenOpenNow } from '../../../common/utils/kitchen';
import { paymentsEnabled } from '../../../common/utils/payments';
import { ratingOrNull } from '../../../common/utils/rating';
import { assertValidCustomizationSelection } from '../../../common/utils/customizations';
import { CartQuoteDto } from './cart-quote.dto';

const hoursSelect = {
  dayOfWeek: true, isClosed: true, session1Start: true, session1End: true, session2Start: true, session2End: true,
} as const;

/**
 * Stateless price quote for a hypothetical cart (website / signed-out app). Uses the
 * same line pricing and buildPriceBreakdown() as the real cart and order placement,
 * so the total here is the total the server would charge (before per-user coin
 * redemption, which needs a signed-in user).
 */
@Injectable()
export class CartQuoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coupons: CouponsService,
  ) {}

  async quote(dto: CartQuoteDto) {
    const mealIds = Array.from(new Set(dto.items.map((i) => i.mealId)));
    const meals = await this.prisma.meal.findMany({
      where: { id: { in: mealIds }, kitchen: activeKitchenWhere() },
      select: {
        id: true, name: true, images: true, price: true, mrp: true, foodType: true, isAvailable: true, kitchenId: true,
        customizationGroups: { select: { name: true, isRequired: true, minSelect: true, maxSelect: true, options: { select: { id: true, name: true, priceDelta: true, isAvailable: true } } } },
        kitchen: {
          select: {
            id: true, name: true, slug: true, logoUrl: true, isVerified: true, rating: true, prepTimeMins: true,
            opensAt: true, closesAt: true, isAcceptingOrders: true,
            operatingHours: { select: hoursSelect },
            holidayOverrides: {
              where: { date: getIstTodayDateOnly() },
              take: 1,
              select: { isClosed: true, session1Start: true, session1End: true, session2Start: true, session2End: true },
            },
          },
        },
      },
    });
    const byId = new Map(meals.map((m) => [m.id, m]));
    const missing = mealIds.filter((id) => !byId.has(id));
    if (missing.length) throw new NotFoundException('One or more items are no longer on the menu');

    const kitchenIds = new Set(meals.map((m) => m.kitchenId));
    if (kitchenIds.size > 1 || (dto.kitchenId && !kitchenIds.has(dto.kitchenId))) {
      throw new BadRequestException({
        message: 'A cart can hold meals from one kitchen only',
        code: 'CART_KITCHEN_CONFLICT',
      });
    }

    const lines = dto.items.map((item) => {
      const meal = byId.get(item.mealId)!;
      const options = meal.customizationGroups.flatMap((g) => g.options);
      assertValidCustomizationSelection(meal.customizationGroups, item.customizationIds ?? [], meal.name);
      const picked = (item.customizationIds ?? []).map((id) => options.find((o) => o.id === id && o.isAvailable));
      if (picked.some((o) => !o)) {
        throw new BadRequestException('One or more selected add-ons are not available for this meal');
      }
      const selected = picked as NonNullable<(typeof picked)[number]>[];
      const unitPrice = meal.price + selected.reduce((s, o) => s + o.priceDelta, 0);
      const quantity = item.quantity ?? 1;
      return {
        mealId: meal.id,
        name: meal.name,
        image: meal.images[0] ?? null,
        foodType: meal.foodType,
        quantity,
        unitPrice,
        lineTotal: unitPrice * quantity,
        isAvailable: meal.isAvailable,
        customizations: selected.map((o) => ({ id: o.id, name: o.name, priceDelta: o.priceDelta })),
      };
    });

    const itemsTotal = lines.reduce((s, l) => s + l.lineTotal, 0);
    const coupon = await this.coupons.evaluate(dto.couponCode, itemsTotal, undefined, meals[0].kitchenId);
    const pricing = buildPriceBreakdown(itemsTotal, coupon.discount, 0);

    const k = meals[0].kitchen;
    const isOpenNow =
      k.isAcceptingOrders &&
      isKitchenOpenNow({
        opensAt: k.opensAt,
        closesAt: k.closesAt,
        operatingHours: k.operatingHours,
        holidayOverride: k.holidayOverrides?.[0] ?? null,
      });
    const unavailable = lines.filter((l) => !l.isAvailable).map((l) => l.name);

    const blockers = [
      ...(unavailable.length ? [`${unavailable.join(', ')} is no longer available`] : []),
      ...(itemsTotal < PRICING.MIN_ORDER_VALUE ? [`Minimum order value is ₹${PRICING.MIN_ORDER_VALUE}`] : []),
      ...(!isOpenNow ? [`${k.name} is closed right now`] : []),
    ];

    return {
      kitchen: {
        id: k.id, name: k.name, slug: k.slug, logoUrl: k.logoUrl, isVerified: k.isVerified,
        rating: ratingOrNull(k.rating), prepTimeMins: k.prepTimeMins, isOpenNow,
      },
      items: lines,
      itemCount: lines.reduce((s, l) => s + l.quantity, 0),
      coupon: {
        code: coupon.valid ? coupon.code : null,
        title: coupon.title ?? null,
        discount: coupon.discount,
        invalidReason: dto.couponCode && !coupon.valid ? coupon.reason ?? 'This coupon code is not valid' : null,
      },
      pricing: { ...pricing, minOrderValue: PRICING.MIN_ORDER_VALUE, freeDeliveryAbove: PRICING.FREE_DELIVERY_ABOVE, taxRatePercent: PRICING.TAX_RATE * 100 },
      checkout: { canCheckout: blockers.length === 0, blockers },
      paymentsEnabled: paymentsEnabled(),
      note: 'FreshBhoj Coins can only be applied once signed in.',
    };
  }
}
