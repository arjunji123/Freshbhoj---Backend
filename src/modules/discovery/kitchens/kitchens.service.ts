import { activeKitchenWhere } from '../../../common/utils/demo';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ratingOrNull } from '../../../common/utils/rating';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { Paginated, paginate, toSkip } from '../../../common/dto/pagination.dto';
import { getIstTodayDateOnly, isKitchenOpenNow } from '../../../common/utils/kitchen';
import { loadClosures } from '../../../common/utils/closures';
import { MEAL_CARD_SELECT, toMealCard, applyMealClosures } from '../meals/meals.selectors';
import { KitchenQueryDto, KitchenSortBy } from './dto/kitchens.dto';

const KITCHEN_CARD_SELECT = Prisma.validator<Prisma.KitchenSelect>()({
  id: true,
  slug: true,
  username: true,
  name: true,
  tagline: true,
  logoUrl: true,
  coverImage: true,
  isVerified: true,
  rating: true,
  ratingCount: true,
  followerCount: true,
  specialities: true,
  kitchenType: true,
  locality: true,
  city: true,
  prepTimeMins: true,
  opensAt: true,
  closesAt: true,
  isAcceptingOrders: true,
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
});

/** Today's holiday override only — re-evaluated per request, not cached at module load. */
function todayHolidayOverrideSelect() {
  return {
    where: { date: getIstTodayDateOnly() },
    take: 1,
    select: {
      isClosed: true,
      session1Start: true,
      session1End: true,
      session2Start: true,
      session2End: true,
    },
  } satisfies Prisma.KitchenHolidayOverrideFindManyArgs;
}

@Injectable()
export class KitchensService {
  constructor(private readonly prisma: PrismaService) {}

  // ──────────────────────────────────────────────────────────────────────────
  // LIST — "Featured / curated kitchens" rail on Home, and the full list
  // ──────────────────────────────────────────────────────────────────────────

  async findAll(query: KitchenQueryDto): Promise<Paginated<any>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.KitchenWhereInput = {
      ...activeKitchenWhere(),
      ...(query.city && { city: { equals: query.city, mode: 'insensitive' } }),
      ...(query.locality && { locality: { equals: query.locality, mode: 'insensitive' } }),
      ...(query.verifiedOnly && { isVerified: true }),
      ...(query.q && {
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { tagline: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
    };

    const select = {
      ...KITCHEN_CARD_SELECT,
      holidayOverrides: todayHolidayOverrideSelect(),
      // One signature dish per card, exactly what the Home rail renders.
      meals: {
        where: { isAvailable: true },
        orderBy: [{ isBestseller: 'desc' }, { orderCount: 'desc' }] as Prisma.MealOrderByWithRelationInput[],
        take: 1,
        select: { id: true, name: true, images: true, price: true },
      },
    };

    // "Open only" depends on wall-clock time, which SQL can't filter on. Filter
    // before paginating so pages stay full and `meta` stays truthful.
    if (query.openOnly) {
      const allRows = await this.prisma.kitchen.findMany({
        where,
        select,
        orderBy: this.buildOrderBy(query.sortBy),
      });
      const open = allRows.map((row) => this.toKitchenCard(row)).filter((k) => k.isOpenNow);
      const start = toSkip(page, limit);
      return paginate(open.slice(start, start + limit), page, limit, open.length);
    }

    const [rows, total] = await Promise.all([
      this.prisma.kitchen.findMany({
        where,
        select,
        orderBy: this.buildOrderBy(query.sortBy),
        skip: toSkip(page, limit),
        take: limit,
      }),
      this.prisma.kitchen.count({ where }),
    ]);

    return paginate(await this.withClosures(rows.map((row) => this.toKitchenCard(row))), page, limit, total);
  }

  /** Adds `closure: { until, message } | null` ("Closed until <date>") to kitchens closed today by a scheduled closure. */
  private async withClosures<T extends { id: string }>(cards: T[]): Promise<Array<T & { closure: { until: string; message: string | null } | null }>> {
    const map = await loadClosures(this.prisma, cards.map((c) => c.id));
    return cards.map((c) => ({ ...c, closure: map.get(c.id) ?? null }));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // DETAIL — Kitchen Profile screen
  // ──────────────────────────────────────────────────────────────────────────

  async findOne(idOrSlug: string, userId?: string) {
    const kitchen = await this.prisma.kitchen.findFirst({
      // A kitchen mid-onboarding (PENDING, unverified) must stay invisible to
      // customers even if someone guesses its id or slug — only ACTIVE
      // kitchens (approved by the team) are ever shown here.
      where: { AND: [activeKitchenWhere()], OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      select: {
        ...KITCHEN_CARD_SELECT,
        holidayOverrides: todayHolidayOverrideSelect(),
        description: true,
        addressLine: true,
        state: true,
        pincode: true,
        latitude: true,
        longitude: true,
        contactPhone: true,
        fssaiLicense: true,
        hygieneScore: true,
        status: true,
        createdAt: true,
        _count: { select: { meals: true, reels: true, reviews: true } },
      },
    });

    if (!kitchen) throw new NotFoundException('Kitchen not found');

    const isFollowing = userId
      ? (await this.prisma.kitchenFollow.findUnique({
          where: { userId_kitchenId: { userId, kitchenId: kitchen.id } },
          select: { id: true },
        })) !== null
      : false;

    const [card] = await this.withClosures([this.toKitchenCard(kitchen)]);
    return {
      ...card,
      description: kitchen.description,
      address: {
        line: kitchen.addressLine,
        locality: kitchen.locality,
        city: kitchen.city,
        state: kitchen.state,
        pincode: kitchen.pincode,
        latitude: kitchen.latitude,
        longitude: kitchen.longitude,
      },
      contactPhone: kitchen.contactPhone,
      fssaiLicense: kitchen.fssaiLicense,
      hygieneScore: kitchen.hygieneScore,
      counts: {
        meals: kitchen._count.meals,
        reels: kitchen._count.reels,
        reviews: kitchen._count.reviews,
      },
      isFollowing,
      memberSince: kitchen.createdAt,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // GALLERY — Phase 1 lightweight photo/video grid
  // ──────────────────────────────────────────────────────────────────────────

  async getMedia(kitchenId: string) {
    await this.assertExists(kitchenId);
    return this.prisma.kitchenMedia.findMany({
      where: { kitchenId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        type: true,
        url: true,
        thumbnailUrl: true,
        caption: true,
        createdAt: true,
      },
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // MENU — reuses the exact meal-card shape from the Home feed
  // ──────────────────────────────────────────────────────────────────────────

  async getMenu(kitchenId: string, page = 1, limit = 30, userId?: string): Promise<Paginated<any>> {
    await this.assertExists(kitchenId);

    const where: Prisma.MealWhereInput = { kitchenId };

    const [rows, total] = await Promise.all([
      this.prisma.meal.findMany({
        where,
        select: MEAL_CARD_SELECT,
        // `id` tiebreak keeps pagination stable when the sort keys tie.
        orderBy: [{ isBestseller: 'desc' }, { isAvailable: 'desc' }, { orderCount: 'desc' }, { id: 'asc' }],
        skip: toSkip(page, limit),
        take: limit,
      }),
      this.prisma.meal.count({ where }),
    ]);
    const favorites = userId && rows.length
      ? await this.prisma.favorite.findMany({ where: { userId, mealId: { in: rows.map((r) => r.id) } }, select: { mealId: true } })
      : [];

    const favouriteIds = new Set(favorites.map((f) => f.mealId));
    return paginate(await applyMealClosures(this.prisma, rows.map((r) => toMealCard(r, favouriteIds))), page, limit, total);
  }

  async getSubscriptionPlans(kitchenId: string) {
    await this.assertExists(kitchenId);

    const plans = await this.prisma.subscriptionPlan.findMany({
      where: { kitchenId, isActive: true },
      orderBy: [{ isPopular: 'desc' }, { createdAt: 'asc' }],
    });

    return plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      billingCycle: plan.billingCycle,
      deliveryDays: plan.deliveryDays,
      mealsPerDay: plan.mealsPerDay,
      priceRs: plan.priceRs,
      originalPriceRs: plan.originalPriceRs,
      discountPercent:
        plan.originalPriceRs && plan.originalPriceRs > plan.priceRs
          ? Math.round(((plan.originalPriceRs - plan.priceRs) / plan.originalPriceRs) * 100)
          : 0,
      dietOptions: plan.dietOptions,
      jainAvailable: plan.jainAvailable,
      slotOptions: plan.slotOptions,
      includesDescription: plan.includesDescription,
      isPopular: plan.isPopular,
    }));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // FOLLOW
  // ──────────────────────────────────────────────────────────────────────────

  async toggleFollow(userId: string, kitchenId: string) {
    await this.assertExists(kitchenId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // deleteMany's count says atomically whether the follow existed, so
        // concurrent taps can't skew followerCount.
        const removed = await tx.kitchenFollow.deleteMany({ where: { userId, kitchenId } });
        if (removed.count === 0) await tx.kitchenFollow.create({ data: { userId, kitchenId } });
        const kitchen = await tx.kitchen.update({
          where: { id: kitchenId },
          data: { followerCount: { [removed.count > 0 ? 'decrement' : 'increment']: 1 } },
          select: { followerCount: true },
        });
        return { kitchenId, isFollowing: removed.count === 0, followerCount: Math.max(kitchen.followerCount, 0) };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const kitchen = await this.prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId }, select: { followerCount: true } });
        return { kitchenId, isFollowing: true, followerCount: kitchen.followerCount };
      }
      throw error;
    }
  }

  async listFollowed(userId: string, page = 1, limit = 20): Promise<Paginated<any>> {
    const where: Prisma.KitchenFollowWhereInput = { userId, kitchen: activeKitchenWhere() };

    const [follows, total] = await Promise.all([
      this.prisma.kitchenFollow.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: toSkip(page, limit),
        take: limit,
        select: {
          kitchen: {
            select: { ...KITCHEN_CARD_SELECT, holidayOverrides: todayHolidayOverrideSelect() },
          },
        },
      }),
      this.prisma.kitchenFollow.count({ where }),
    ]);

    const cards = await this.withClosures(follows.map((f) => ({ ...this.toKitchenCard(f.kitchen), isFollowing: true })));
    return paginate(cards, page, limit, total);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  private toKitchenCard(kitchen: any) {
    const isOpenNow =
      kitchen.isAcceptingOrders &&
      isKitchenOpenNow({
        opensAt: kitchen.opensAt,
        closesAt: kitchen.closesAt,
        operatingHours: kitchen.operatingHours,
        holidayOverride: kitchen.holidayOverrides?.[0] ?? null,
      });

    return {
      id: kitchen.id,
      slug: kitchen.slug,
      username: kitchen.username,
      name: kitchen.name,
      tagline: kitchen.tagline,
      logoUrl: kitchen.logoUrl,
      coverImage: kitchen.coverImage,
      isVerified: kitchen.isVerified,
      rating: ratingOrNull(kitchen.rating),
      ratingCount: kitchen.ratingCount,
      followerCount: kitchen.followerCount,
      specialities: kitchen.specialities ?? [],
      kitchenType: kitchen.kitchenType ?? null,
      locality: kitchen.locality,
      city: kitchen.city,
      prepTimeMins: kitchen.prepTimeMins,
      openingHours: { opensAt: kitchen.opensAt, closesAt: kitchen.closesAt },
      isOpenNow,
      signatureDish: kitchen.meals?.[0]
        ? {
            id: kitchen.meals[0].id,
            name: kitchen.meals[0].name,
            image: kitchen.meals[0].images?.[0] ?? null,
            price: kitchen.meals[0].price,
          }
        : null,
    };
  }

  /** `id` is the final tiebreaker so equal sort keys paginate stably (no duplicated / skipped rows between pages). */
  private buildOrderBy(sortBy?: KitchenSortBy): Prisma.KitchenOrderByWithRelationInput[] {
    return [...this.sortKeys(sortBy), { id: 'asc' }];
  }

  private sortKeys(sortBy?: KitchenSortBy): Prisma.KitchenOrderByWithRelationInput[] {
    switch (sortBy) {
      case KitchenSortBy.RATING:
        return [{ rating: 'desc' }, { ratingCount: 'desc' }];
      case KitchenSortBy.NEWEST:
        return [{ createdAt: 'desc' }];
      case KitchenSortBy.POPULAR:
        return [{ followerCount: 'desc' }];
      case KitchenSortBy.RECOMMENDED:
      default:
        return [{ isVerified: 'desc' }, { rating: 'desc' }, { followerCount: 'desc' }];
    }
  }

  /**
   * Used by every endpoint that scopes a request to one kitchen (gallery,
   * menu, follow). Only matches ACTIVE kitchens — the same visibility rule as
   * `findOne` — so a kitchen mid-onboarding cannot be reached by id even from
   * an authenticated request.
   */
  private async assertExists(kitchenId: string) {
    const exists = await this.prisma.kitchen.findFirst({
      where: { id: kitchenId, ...activeKitchenWhere() },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Kitchen not found');
  }
}
