import { activeKitchenWhere } from '../../../common/utils/demo';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ratingOrNull } from '../../../common/utils/rating';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { Paginated, paginate, toSkip } from '../../../common/dto/pagination.dto';
import { boundingBox, formatDistance, haversineKm } from '../../../common/utils/kitchen';
import { decodeCursor, keysetOrderBy, keysetWhere, KeysetKey, sliceKeyset, encodeCursor } from '../../../common/utils/keyset';
import { BadRequestException } from '@nestjs/common';
import { FitQueryDto, MealQueryDto, MealSortBy, TrendingNearbyQueryDto } from './dto/meals.dto';
import { GoalTag } from '@prisma/client';
import {
  MEAL_CARD_SELECT,
  MEAL_DETAIL_SELECT,
  NEARBY_KITCHEN_SELECT,
  toMealCard,
  applyMealClosures,
  toMealDetail,
} from './meals.selectors';

const FIT_GOAL_TAGS: GoalTag[] = [
  GoalTag.HIGH_PROTEIN,
  GoalTag.LOW_CALORIE,
  GoalTag.WEIGHT_LOSS,
  GoalTag.MUSCLE_GAIN,
  GoalTag.HEALTHY_LIFESTYLE,
];
const FIT_POOL_SIZE = 60;
const FIT_LIGHT_KCAL = 450;
const FIT_MIN_PROTEIN = 20;
const FIT_CACHE_TTL_MS = 60_000;

@Injectable()
export class MealsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Short-lived, per-instance cache for the BhojFit rails (the redis service is currently a stub). */
  private readonly fitCache = new Map<string, { at: number; rows: { pool: any[]; light: any[] } }>();

  // ──────────────────────────────────────────────────────────────────────────
  // LIST / SEARCH / FILTER — backs the Home feed, Search, and kitchen menus
  // ──────────────────────────────────────────────────────────────────────────

  async findAll(query: MealQueryDto, userId?: string): Promise<Paginated<any>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where = this.buildWhere(query);
    const keys = this.cursorKeys(query.sortBy);

    if (query.cursor) {
      if (query.openOnly || !keys) {
        throw new BadRequestException('cursor is not supported with openOnly or this sortBy; use page/limit');
      }
      const { values } = decodeCursor(query.cursor, keys);
      const [rows, favouriteIds] = await Promise.all([
        this.prisma.meal.findMany({
          where: { AND: [where, keysetWhere(keys, values)] },
          select: { ...MEAL_CARD_SELECT, orderCount: true, createdAt: true },
          orderBy: keysetOrderBy(keys) as Prisma.MealOrderByWithRelationInput[],
          take: limit + 1, // +1 row answers "is there a next page" without a COUNT
        }),
        this.getFavouriteIds(userId),
      ]);
      const sliced = sliceKeyset(rows, limit, keys);
      const cards = await applyMealClosures(this.prisma, sliced.items.map((row) => toMealCard(row, favouriteIds)));
      return {
        items: cards,
        meta: { page: 1, limit, total: null as any, totalPages: null as any, hasNextPage: sliced.hasNext, nextCursor: sliced.nextCursor },
      } as Paginated<any>;
    }

    // "Open only" depends on wall-clock time, which SQL can't filter on. A
    // post-pagination filter would return short pages and a wrong total (and
    // stall the app's infinite scroll), so in that mode we load the whole
    // matching set, filter it, and paginate in memory.
    if (query.openOnly) {
      const [allRows, favouriteIds] = await Promise.all([
        this.prisma.meal.findMany({
          where,
          select: MEAL_CARD_SELECT,
          orderBy: this.buildOrderBy(query.sortBy),
        }),
        this.getFavouriteIds(userId),
      ]);
      const open = (await applyMealClosures(this.prisma, allRows.map((row) => toMealCard(row, favouriteIds)))).filter((m) => m.isOrderable);
      const start = toSkip(page, limit);
      return paginate(open.slice(start, start + limit), page, limit, open.length);
    }

    const [rows, total, favouriteIds] = await Promise.all([
      this.prisma.meal.findMany({
        where,
        select: { ...MEAL_CARD_SELECT, orderCount: true, createdAt: true },
        orderBy: this.buildOrderBy(query.sortBy),
        skip: toSkip(page, limit),
        take: limit,
      }),
      this.prisma.meal.count({ where }),
      this.getFavouriteIds(userId),
    ]);

    const result = paginate(await applyMealClosures(this.prisma, rows.map((row) => toMealCard(row, favouriteIds))), page, limit, total);
    // Additive: lets a client switch to keyset paging after the first page.
    const last = rows[rows.length - 1];
    (result.meta as any).nextCursor = keys && last && result.meta.hasNextPage ? encodeCursor(last as any, keys) : null;
    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // BHOJFIT — curated healthy rails in one round-trip
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Two indexed queries run in parallel: a pool of the highest-protein healthy
   * meals (feeds both "protein champions" and the kitchen ranking) and the
   * leanest high-protein meals under the calorie ceiling. Rows are cached for a
   * minute since they are identical for every customer; only `isFavorite` and
   * the open/closed check are applied per request.
   */
  async findFitOverview(query: FitQueryDto, userId?: string) {
    const limit = query.limit ?? 8;
    const tags = query.goalTags?.length ? query.goalTags : FIT_GOAL_TAGS;
    const cacheKey = [...tags].sort().join(',');

    let entry = this.fitCache.get(cacheKey);
    if (!entry || Date.now() - entry.at > FIT_CACHE_TTL_MS) {
      const base: Prisma.MealWhereInput = {
        isAvailable: true,
        kitchen: activeKitchenWhere(),
        goalTags: { hasSome: tags },
        proteinG: { not: null },
      };
      const proteinFirst: Prisma.MealOrderByWithRelationInput[] = [
        { proteinG: { sort: 'desc', nulls: 'last' } },
        { rating: 'desc' },
      ];
      const [pool, light] = await Promise.all([
        this.prisma.meal.findMany({ where: base, select: MEAL_CARD_SELECT, orderBy: proteinFirst, take: FIT_POOL_SIZE }),
        this.prisma.meal.findMany({
          where: { ...base, calories: { gt: 0, lte: FIT_LIGHT_KCAL } },
          select: MEAL_CARD_SELECT,
          orderBy: proteinFirst,
          take: limit * 2,
        }),
      ]);
      entry = { at: Date.now(), rows: { pool, light } };
      this.fitCache.set(cacheKey, entry);
      if (this.fitCache.size > 20) this.fitCache.delete(this.fitCache.keys().next().value as string);
    }

    const favouriteIds = await this.getFavouriteIds(userId);
    const pool = entry.rows.pool.map((r) => toMealCard(r, favouriteIds)).filter((m) => m.isOrderable);
    const light = entry.rows.light.map((r) => toMealCard(r, favouriteIds)).filter((m) => m.isOrderable);

    const byKitchen = new Map<string, { kitchen: any; protein: number; count: number }>();
    for (const m of pool) {
      const e = byKitchen.get(m.kitchen.id) ?? { kitchen: m.kitchen, protein: 0, count: 0 };
      e.protein += m.nutrition.proteinG ?? 0;
      e.count += 1;
      byKitchen.set(m.kitchen.id, e);
    }
    const kitchens = [...byKitchen.values()]
      .map(({ kitchen, protein, count }) => ({
        id: kitchen.id,
        name: kitchen.name,
        slug: kitchen.slug,
        locality: kitchen.locality,
        isVerified: kitchen.isVerified,
        rating: ratingOrNull(kitchen.rating),
        mealCount: count,
        avgProteinG: Math.round(protein / count),
      }))
      .sort((a, b) => b.avgProteinG - a.avgProteinG || b.mealCount - a.mealCount)
      .slice(0, limit);

    return {
      proteinChampions: pool.filter((m) => (m.nutrition.proteinG ?? 0) >= FIT_MIN_PROTEIN).slice(0, limit),
      lightAndLean: light.slice(0, limit),
      kitchens,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // TRENDING NEAR YOU — demand-ranked, radius-limited
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Ranks by real demand (orders, then rating) among kitchens the customer can
   * actually be delivered from.
   *
   * The radius is applied as an indexed bounding-box prefilter in SQL and then
   * refined with an exact haversine distance in JS — Postgres cannot index a
   * trigonometric expression without PostGIS, and adding PostGIS for one rail
   * is not a trade worth making yet.
   */
  async findTrendingNearby(query: TrendingNearbyQueryDto, userId?: string): Promise<Paginated<any>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const radiusKm = query.radiusKm ?? 8;
    const box = boundingBox(query.lat, query.lng, radiusKm);

    const where: Prisma.MealWhereInput = {
      isAvailable: true,
      kitchen: {
        ...activeKitchenWhere(),
        latitude: { gte: box.minLat, lte: box.maxLat },
        longitude: { gte: box.minLng, lte: box.maxLng },
      },
      ...(query.goalTags?.length && { goalTags: { hasSome: query.goalTags } }),
      ...(query.cuisine && { cuisine: { slug: query.cuisine } }),
    };

    const [rows, favouriteIds] = await Promise.all([
      this.prisma.meal.findMany({
        where,
        select: { ...MEAL_CARD_SELECT, kitchen: { select: NEARBY_KITCHEN_SELECT } },
        // A deterministic final tiebreak matters here: every fresh dish
        // starts at orderCount/rating/ratingCount = 0, so without one,
        // Postgres's tie order is unspecified and a genuinely-in-radius dish
        // can be arbitrarily dropped by the `take` over-fetch below once
        // enough zero-engagement dishes exist in the same bounding box.
        orderBy: [{ orderCount: 'desc' }, { rating: 'desc' }, { ratingCount: 'desc' }, { createdAt: 'desc' }],
        // Over-fetch: the box is wider than the circle, so some rows are
        // dropped by the exact distance check below. The deterministic
        // tiebreak above guarantees a genuinely-in-radius dish is never
        // *arbitrarily* excluded, but a small `take` can still legitimately
        // truncate it once a bounding box has many candidates (confirmed via
        // this exact scenario — a shared dev DB accumulating 100+ test dishes
        // in one small radius from repeated smoke-test runs). A flat floor
        // keeps this robust without an unbounded scan on a real, sparser
        // production dataset.
        take: Math.max((page + 2) * limit, 200),
      }),
      this.getFavouriteIds(userId),
    ]);

    const withinRadius = rows
      .map((row) => {
        const kitchen = row.kitchen as any;
        const distanceKm = haversineKm(query.lat, query.lng, kitchen.latitude, kitchen.longitude);
        return { row, distanceKm };
      })
      .filter(({ distanceKm }) => distanceKm <= radiusKm);

    const total = withinRadius.length;
    const pageRows = withinRadius.slice(toSkip(page, limit), toSkip(page, limit) + limit);

    const items = pageRows.map(({ row, distanceKm }) => ({
      ...toMealCard(row as any, favouriteIds),
      distanceKm,
      distanceLabel: formatDistance(distanceKm),
    }));

    return paginate(items, page, limit, total);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // DETAIL — nutrition transparency page
  // ──────────────────────────────────────────────────────────────────────────

  async findOne(mealId: string, userId?: string) {
    const meal = await this.prisma.meal.findFirst({
      // A dish from a kitchen that isn't ACTIVE yet (mid-onboarding, paused,
      // suspended) must not be reachable by id even though it has one — the
      // same visibility rule `findAll` already applies to the listing.
      where: { id: mealId, kitchen: activeKitchenWhere() },
      select: MEAL_DETAIL_SELECT,
    });

    if (!meal) throw new NotFoundException('Meal not found');

    const favouriteIds = await this.getFavouriteIds(userId);
    const [detail] = await applyMealClosures(this.prisma, [toMealDetail(meal, favouriteIds.has(meal.id))]);
    return detail;
  }

  /** "You may also like" — same kitchen first, then same category elsewhere. */
  async findSimilar(mealId: string, limit = 6, userId?: string) {
    const meal = await this.prisma.meal.findFirst({
      where: { id: mealId, kitchen: activeKitchenWhere() },
      select: { id: true, kitchenId: true, categoryId: true, goalTags: true },
    });
    if (!meal) throw new NotFoundException('Meal not found');

    const [rows, favouriteIds] = await Promise.all([
      this.prisma.meal.findMany({
        where: {
          id: { not: meal.id },
          isAvailable: true,
          kitchen: activeKitchenWhere(),
          OR: [
            { kitchenId: meal.kitchenId },
            ...(meal.categoryId ? [{ categoryId: meal.categoryId }] : []),
            ...(meal.goalTags.length ? [{ goalTags: { hasSome: meal.goalTags } }] : []),
          ],
        },
        select: MEAL_CARD_SELECT,
        orderBy: [{ rating: 'desc' }, { orderCount: 'desc' }],
        take: limit,
      }),
      this.getFavouriteIds(userId),
    ]);

    return rows.map((row) => toMealCard(row, favouriteIds));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // FAVORITES
  // ──────────────────────────────────────────────────────────────────────────

  async toggleFavorite(userId: string, mealId: string) {
    const meal = await this.prisma.meal.findFirst({
      where: { id: mealId, kitchen: activeKitchenWhere() },
      select: { id: true },
    });
    if (!meal) throw new NotFoundException('Meal not found');

    const removed = await this.prisma.favorite.deleteMany({ where: { userId, mealId } });
    if (removed.count > 0) return { mealId, isFavorite: false };

    try {
      await this.prisma.favorite.create({ data: { userId, mealId } });
    } catch (error) {
      // A concurrent double-tap already created it — still "favourited".
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
    return { mealId, isFavorite: true };
  }

  async listFavorites(userId: string, page = 1, limit = 20): Promise<Paginated<any>> {
    const where: Prisma.FavoriteWhereInput = { userId, meal: { kitchen: activeKitchenWhere() } };

    const [favorites, total] = await Promise.all([
      this.prisma.favorite.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: toSkip(page, limit),
        take: limit,
        select: { meal: { select: MEAL_CARD_SELECT } },
      }),
      this.prisma.favorite.count({ where }),
    ]);

    const ids = new Set(favorites.map((f) => f.meal.id));
    return paginate(favorites.map((f) => toMealCard(f.meal, ids)), page, limit, total);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  private buildWhere(query: MealQueryDto): Prisma.MealWhereInput {
    const where: Prisma.MealWhereInput = {
      isAvailable: true,
      kitchen: activeKitchenWhere(),
    };
    const and: Prisma.MealWhereInput[] = [];

    if (query.q) {
      and.push({
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { description: { contains: query.q, mode: 'insensitive' } },
          { kitchen: { name: { contains: query.q, mode: 'insensitive' } } },
        ],
      });
    }

    if (query.goalTags?.length) and.push({ goalTags: { hasSome: query.goalTags } });
    if (query.slots?.length) and.push({ slots: { hasSome: query.slots } });
    if (query.foodTypes?.length) and.push({ foodType: { in: query.foodTypes } });
    if (query.category) and.push({ category: { slug: query.category } });
    if (query.cuisine) and.push({ cuisine: { slug: query.cuisine } });
    if (query.kitchenId) and.push({ kitchenId: query.kitchenId });

    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      and.push({
        price: {
          ...(query.minPrice !== undefined && { gte: query.minPrice }),
          ...(query.maxPrice !== undefined && { lte: query.maxPrice }),
        },
      });
    }

    if (query.maxCalories !== undefined) and.push({ calories: { lte: query.maxCalories } });
    if (query.minProtein !== undefined) and.push({ proteinG: { gte: query.minProtein } });

    if (and.length) where.AND = and;
    return where;
  }

  /** Keyset keys matching `buildOrderBy` exactly, or null for sorts on nullable columns (those stay page-based). */
  private cursorKeys(sortBy?: MealSortBy): KeysetKey[] | null {
    const id: KeysetKey = { field: 'id', dir: 'asc', kind: 'string' };
    switch (sortBy) {
      case MealSortBy.RATING:
        return [{ field: 'rating', dir: 'desc', kind: 'number' }, { field: 'ratingCount', dir: 'desc', kind: 'number' }, id];
      case MealSortBy.PRICE_LOW:
        return [{ field: 'price', dir: 'asc', kind: 'number' }, id];
      case MealSortBy.PRICE_HIGH:
        return [{ field: 'price', dir: 'desc', kind: 'number' }, id];
      case MealSortBy.NEWEST:
        return [{ field: 'createdAt', dir: 'desc', kind: 'date' }, id];
      case MealSortBy.RECOMMENDED:
      case undefined:
        return [
          { field: 'isBestseller', dir: 'desc', kind: 'boolean' },
          { field: 'orderCount', dir: 'desc', kind: 'number' },
          { field: 'rating', dir: 'desc', kind: 'number' },
          id,
        ];
      default:
        return null;
    }
  }

  /** Appends a unique `id` tiebreak so skip/take pagination never repeats or drops rows when sort keys tie. */
  private buildOrderBy(sortBy?: MealSortBy): Prisma.MealOrderByWithRelationInput[] {
    return [...this.sortKeys(sortBy), { id: 'asc' }];
  }

  private sortKeys(sortBy?: MealSortBy): Prisma.MealOrderByWithRelationInput[] {
    switch (sortBy) {
      case MealSortBy.RATING:
        return [{ rating: 'desc' }, { ratingCount: 'desc' }];
      case MealSortBy.PRICE_LOW:
        return [{ price: 'asc' }];
      case MealSortBy.PRICE_HIGH:
        return [{ price: 'desc' }];
      case MealSortBy.CALORIES_LOW:
        return [{ calories: 'asc' }];
      case MealSortBy.PROTEIN_HIGH:
        // Postgres sorts NULL first on DESC, which would put meals with no data on top.
        return [{ proteinG: { sort: 'desc', nulls: 'last' } }];
      case MealSortBy.PREP_TIME_LOW:
        return [{ prepTimeMins: 'asc' }];
      case MealSortBy.NEWEST:
        return [{ createdAt: 'desc' }];
      case MealSortBy.RECOMMENDED:
      default:
        // Bestsellers first, then what people actually order, then rating.
        return [{ isBestseller: 'desc' }, { orderCount: 'desc' }, { rating: 'desc' }];
    }
  }

  /** One query for the whole page instead of an is-favourite check per card. */
  private async getFavouriteIds(userId?: string): Promise<Set<string>> {
    if (!userId) return new Set();
    const favorites = await this.prisma.favorite.findMany({
      where: { userId },
      select: { mealId: true },
    });
    return new Set(favorites.map((f) => f.mealId));
  }
}
