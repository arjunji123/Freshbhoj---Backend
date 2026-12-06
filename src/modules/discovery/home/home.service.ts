import { activeKitchenWhere, isDemoVisible } from '../../../common/utils/demo';
import { Injectable } from '@nestjs/common';
import { GoalTag, HomeBannerPlacement, MealSlot } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { refCache } from '../../../common/cache/ttl-cache';
import { CatalogService } from '../catalog/catalog.service';
import { OrdersService } from '../../customer/orders/orders.service';
import { ReelsService } from '../reels/reels.service';
import { ReelFeedType } from '../reels/dto/reels.dto';

@Injectable()
export class HomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogService: CatalogService,
    private readonly ordersService: OrdersService,
    private readonly reelsService: ReelsService,
  ) {}

  /**
   * Everything the Home screen renders above the infinite meal feed, in one
   * round-trip. The feed itself paginates separately via GET /meals, so this
   * payload stays a fixed size no matter how far the user scrolls.
   */
  async getFeed(userId?: string) {
    // Newly-joined kitchens and the recommended meal feed each have their own
    // dedicated queries on the client (`useKitchens`, `useMealFeed`), so this
    // aggregated payload only computes what nothing else already fetches.
    const city = userId
      ? (await this.prisma.user.findUnique({ where: { id: userId }, select: { city: true } }))?.city ?? undefined
      : undefined;
    const [categories, trendingReels, activeOrders, banners] = await Promise.all([
      this.catalogService.getCategories(),
      this.reelsService.getFeed({ page: 1, limit: 6, feed: ReelFeedType.TRENDING }, userId),
      userId ? this.ordersService.findActive(userId) : Promise.resolve([]),
      this.getBanners(undefined, city),
    ]);

    return {
      greeting: this.buildGreeting(),
      /** The slot we lead with, so Home feels different at 8am vs 8pm. */
      currentSlot: this.currentSlot(),
      goalTags: this.catalogService.getGoalTags(),
      categories,
      trendingReels: trendingReels.items,
      activeOrders,
      banners,
    };
  }

  /** Active, in-window promo banners (city null = everywhere), in display order. */
  getBanners(placement?: HomeBannerPlacement, city?: string) {
    // 30 s: banners have start/end windows, so the cache must stay shorter than any realistic schedule edit.
    return refCache.getOrSet(`banners:${placement ?? '*'}:${(city ?? '').toLowerCase()}`, 30_000, () => this.queryBanners(placement, city));
  }

  private async queryBanners(placement?: HomeBannerPlacement, city?: string) {
    const now = new Date();
    return this.prisma.homeBanner.findMany({
      where: {
        isActive: true,
        ...(placement ? { placement } : {}),
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
          { OR: [{ city: null }, ...(city ? [{ city: { equals: city, mode: 'insensitive' as const } }] : [])] },
        ],
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, title: true, subtitle: true, imageUrl: true, gradientFrom: true, gradientTo: true,
        ctaLabel: true, ctaType: true, ctaTarget: true, placement: true, sortOrder: true,
      },
    });
  }

  /** Search suggestions shown before the user has typed anything. */
  getSearchSuggestions() {
    return refCache.getOrSet(`home:suggest:${isDemoVisible()}`, 60_000, () => this.querySuggestions());
  }

  private async querySuggestions() {
    const [popularMeals, popularKitchens] = await Promise.all([
      this.prisma.meal.findMany({
        where: { isAvailable: true, kitchen: activeKitchenWhere() },
        orderBy: { orderCount: 'desc' },
        take: 8,
        select: { id: true, name: true },
      }),
      this.prisma.kitchen.findMany({
        where: activeKitchenWhere(),
        orderBy: { followerCount: 'desc' },
        take: 6,
        select: { id: true, name: true, slug: true, logoUrl: true, isVerified: true },
      }),
    ]);

    return {
      trendingSearches: popularMeals.map((m) => m.name),
      popularKitchens,
      goalTags: this.catalogService.getGoalTags(),
    };
  }

  private buildGreeting(): string {
    const hour = this.istHour();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  private currentSlot(): MealSlot {
    const hour = this.istHour();
    if (hour < 11) return MealSlot.BREAKFAST;
    if (hour < 16) return MealSlot.LUNCH;
    if (hour < 19) return MealSlot.SNACKS;
    return MealSlot.DINNER;
  }

  private istHour(): number {
    const now = new Date();
    const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60_000);
    return ist.getHours();
  }

  /** Exported for reuse; keeps the enum import honest. */
  static readonly ALL_GOALS = Object.values(GoalTag);
}
