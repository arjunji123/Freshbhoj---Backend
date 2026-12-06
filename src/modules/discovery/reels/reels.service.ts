import { activeKitchenWhere } from '../../../common/utils/demo';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ratingOrNull } from '../../../common/utils/rating';
import { Prisma, ReelCampaignStatus, ReelStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { Paginated, paginate, toSkip } from '../../../common/dto/pagination.dto';
import { getIstCalendarDate } from '../../../common/utils/kitchen';
import { ReelFeedQueryDto, ReelFeedType } from './dto/reels.dto';
import { decodeCursor, encodeCursor, keysetOrderBy, keysetWhere, KeysetKey, sliceKeyset } from '../../../common/utils/keyset';
import { TIER_FEATURES } from '../../kitchen/portal/premium/premium.service';

/** Ad-slot policy for the FOR_YOU feed: one promoted reel per PROMO_GROUP items (4 organic + 1 promoted). */
const PROMO_GROUP = 5;
/** Score given to a premium-priority reel that has no paid campaign (a campaign scores its dailyBudgetRs). */
const PREMIUM_BASE_SCORE = 10;
/** Cap on premium-priority reels pulled into the promoted pool per kitchen. */
const PREMIUM_REELS_PER_KITCHEN = 5;

const REEL_SELECT = Prisma.validator<Prisma.ReelSelect>()({
  id: true,
  videoUrl: true,
  thumbnailUrl: true,
  caption: true,
  hashtags: true,
  durationSec: true,
  viewCount: true,
  likeCount: true,
  hideLikeCount: true,
  shareCount: true,
  commentCount: true,
  publishedAt: true,
  kitchen: {
    select: {
      id: true,
      slug: true,
      name: true,
      logoUrl: true,
      isVerified: true,
      rating: true,
      locality: true,
    },
  },
  meal: {
    select: {
      id: true,
      name: true,
      price: true,
      mrp: true,
      images: true,
      foodType: true,
      calories: true,
      proteinG: true,
      isAvailable: true,
    },
  },
});

/** Sort-key columns needed to build the next cursor (selected in addition to REEL_SELECT, never returned). */
const KEY_COLUMNS = { likeCount: true, viewCount: true, publishedAt: true } as const;

type ReelRow = Prisma.ReelGetPayload<{ select: typeof REEL_SELECT }>;

@Injectable()
export class ReelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // FEED
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Free-text reel search. Every word the user types has to match *something* about the reel — its
   * caption, a hashtag, the kitchen's name or @username, or the dish it sells (name, description,
   * cuisine) — so "butter chicken sharma" narrows down instead of widening. Hashtags match partially
   * too (`butter` finds `#butterchicken`), which Prisma's array filters can't do, hence the raw lookup.
   */
  private async searchWhere(q?: string): Promise<Prisma.ReelWhereInput> {
    const terms = (q ?? '')
      .replace(/#/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .slice(0, 6);
    if (!terms.length) return {};

    const perTerm = await Promise.all(
      terms.map(async (term) => {
        const tagRows = await this.prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM reels
          WHERE EXISTS (SELECT 1 FROM unnest(hashtags) AS h WHERE h ILIKE ${`%${term}%`})`;
        const contains = { contains: term, mode: 'insensitive' as const };
        return {
          OR: [
            { id: { in: tagRows.map((r) => r.id) } },
            { caption: contains },
            { kitchen: { name: contains } },
            { kitchen: { username: contains } },
            { meal: { name: contains } },
            { meal: { description: contains } },
            { meal: { cuisine: { name: contains } } },
          ],
        } satisfies Prisma.ReelWhereInput;
      }),
    );
    return { AND: perTerm };
  }

  async getFeed(query: ReelFeedQueryDto, userId?: string): Promise<Paginated<any>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;

    const where: Prisma.ReelWhereInput = {
      status: ReelStatus.PUBLISHED,
      isPaused: false,
      kitchen: activeKitchenWhere(),
      ...(query.kitchenId && { kitchenId: query.kitchenId }),
      ...(query.cuisineId && { meal: { cuisineId: query.cuisineId } }),
      ...(await this.searchWhere(query.q)),
    };

    if (query.feed === ReelFeedType.FOLLOWING) {
      if (!userId) {
        // Signed-out users have nobody to follow — an empty feed, not an error.
        return paginate([], page, limit, 0);
      }
      where.kitchen = { ...(where.kitchen as object), followers: { some: { userId } } };
    }

    if (query.feed === ReelFeedType.TRENDING) {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      where.publishedAt = { gte: sevenDaysAgo };
    }

    // Keyset mode: `cursor` replaces `page`, skips the COUNT and stays stable while new reels are published.
    const keys = this.cursorKeys(query.feed);
    let cursorValues: any[] | null = null;
    let servedPages = 0;
    if (query.cursor) {
      const decoded = decodeCursor(query.cursor, keys);
      cursorValues = decoded.values;
      servedPages = decoded.extra ?? 0;
    }
    const slot = query.cursor ? servedPages + 1 : page; // 1-based position in the feed, drives promoted rotation
    const withCursor = (w: Prisma.ReelWhereInput): Prisma.ReelWhereInput =>
      cursorValues ? { AND: [w, keysetWhere(keys, cursorValues) as Prisma.ReelWhereInput] } : w;
    const keyOrder = keysetOrderBy(keys) as Prisma.ReelOrderByWithRelationInput[];

    // Promoted slots only on the plain "For you" discovery feed (not search / filters / a kitchen's own reels).
    const promote =
      (query.feed ?? ReelFeedType.FOR_YOU) === ReelFeedType.FOR_YOU &&
      !query.q && !query.kitchenId && !query.cuisineId;
    const promotedPool = promote ? await this.getPromotedPool(where) : [];
    const promotedPerPage = Math.min(promotedPool.length, Math.floor(limit / PROMO_GROUP));

    if (promotedPerPage > 0) {
      // Rotate through the pool page by page; indices are distinct within a page.
      const picked: ReelRow[] = [];
      for (let i = 0; i < promotedPerPage; i++) {
        picked.push(promotedPool[(((slot - 1) * promotedPerPage) + i) % promotedPool.length]);
      }
      const organicLimit = limit - promotedPerPage;
      const organicWhere: Prisma.ReelWhereInput = { ...where, id: { notIn: promotedPool.map((r) => r.id) } };
      const [organicRows, organicTotal] = await Promise.all([
        this.prisma.reel.findMany({
          where: withCursor(organicWhere),
          select: { ...REEL_SELECT, ...KEY_COLUMNS },
          orderBy: query.cursor ? keyOrder : this.buildOrderBy(query.feed),
          ...(query.cursor ? {} : { skip: toSkip(page, organicLimit) }),
          take: query.cursor ? organicLimit + 1 : organicLimit,
        }),
        query.cursor ? Promise.resolve(null) : this.prisma.reel.count({ where: organicWhere }),
      ]);
      const sliced = sliceKeyset(organicRows as any[], organicLimit, keys, slot);
      const organic = (query.cursor ? sliced.items : organicRows) as ReelRow[];
      // Interleave: promoted lands at slot 2 of every group of 5 (never first, so the page opens organically).
      const merged: Array<{ row: ReelRow; sponsored: boolean }> = organic.map((row) => ({ row, sponsored: false }));
      picked.forEach((row, i) => {
        merged.splice(Math.min(1 + i * PROMO_GROUP, merged.length), 0, { row, sponsored: true });
      });
      const ids = merged.map((m) => m.row.id);
      const [engagement] = await Promise.all([this.getEngagement(userId, ids), this.trackImpressions(ids)]);
      const items = merged.map((m) => this.toReel(m.row, engagement, m.sponsored));
      if (query.cursor) return this.cursorPage(items, organicLimit, sliced.hasNext, sliced.nextCursor);
      const res = paginate(items, page, organicLimit, organicTotal as number);
      const last = organicRows[organicRows.length - 1];
      (res.meta as any).nextCursor = last && res.meta.hasNextPage ? encodeCursor(last as any, keys, slot) : null;
      return res;
    }

    const [rows, total] = await Promise.all([
      this.prisma.reel.findMany({
        where: withCursor(where),
        select: { ...REEL_SELECT, ...KEY_COLUMNS },
        orderBy: query.cursor ? keyOrder : this.buildOrderBy(query.feed),
        ...(query.cursor ? {} : { skip: toSkip(page, limit) }),
        take: query.cursor ? limit + 1 : limit,
      }),
      query.cursor ? Promise.resolve(null) : this.prisma.reel.count({ where }),
    ]);

    const sliced = sliceKeyset(rows as any[], limit, keys, slot);
    const pageRows = (query.cursor ? sliced.items : rows) as ReelRow[];
    const ids = pageRows.map((r) => r.id);
    const [engagement] = await Promise.all([this.getEngagement(userId, ids), this.trackImpressions(ids)]);
    const items = pageRows.map((r) => this.toReel(r, engagement));
    if (query.cursor) return this.cursorPage(items, limit, sliced.hasNext, sliced.nextCursor);
    const res = paginate(items, page, limit, total as number);
    const last = rows[rows.length - 1];
    (res.meta as any).nextCursor = last && res.meta.hasNextPage ? encodeCursor(last as any, keys, slot) : null;
    return res;
  }

  private cursorPage(items: any[], limit: number, hasNextPage: boolean, nextCursor: string | null): Paginated<any> {
    return {
      items,
      meta: { page: 1, limit, total: null as any, totalPages: null as any, hasNextPage, nextCursor } as any,
    };
  }

  /** Keyset keys that mirror `buildOrderBy` exactly (so page mode and cursor mode serve the same order). */
  private cursorKeys(feed?: ReelFeedType): KeysetKey[] {
    const id: KeysetKey = { field: 'id', dir: 'asc', kind: 'string' };
    switch (feed) {
      case ReelFeedType.TRENDING:
        return [{ field: 'likeCount', dir: 'desc', kind: 'number' }, { field: 'viewCount', dir: 'desc', kind: 'number' }, id];
      case ReelFeedType.FOLLOWING:
        return [{ field: 'publishedAt', dir: 'desc', kind: 'date' }, id];
      default:
        return [
          { field: 'publishedAt', dir: 'desc', kind: 'date' },
          { field: 'likeCount', dir: 'desc', kind: 'number' },
          id,
        ];
    }
  }

  /**
   * Reels eligible for a promoted slot, best first: an ACTIVE, in-date `ReelCampaign` (budget is paid up
   * front from the wallet, so ACTIVE + in-date means funded) scores its `dailyBudgetRs`; reels of kitchens
   * on a premium tier with `priorityBoostMultiplier` > 1 score a base value. Both are scaled by the
   * kitchen's multiplier. Must still satisfy the normal feed visibility `where`.
   */
  private async getPromotedPool(visible: Prisma.ReelWhereInput): Promise<ReelRow[]> {
    const today = getIstCalendarDate();
    const [campaigns, premiums] = await Promise.all([
      this.prisma.reelCampaign.findMany({
        where: {
          status: ReelCampaignStatus.ACTIVE,
          OR: [{ endDate: null }, { endDate: { gte: today } }],
          reel: visible,
        },
        select: { reelId: true, dailyBudgetRs: true, kitchenId: true },
      }),
      this.prisma.kitchenPremiumSubscription.findMany({
        where: { status: 'ACTIVE', currentPeriodEnd: { gte: today } },
        select: { kitchenId: true, tier: true },
      }),
    ]);
    const multiplier = new Map<string, number>();
    for (const p of premiums) multiplier.set(p.kitchenId, TIER_FEATURES[p.tier].priorityBoostMultiplier);

    const score = new Map<string, number>();
    for (const c of campaigns) {
      score.set(c.reelId, Math.max(score.get(c.reelId) ?? 0, c.dailyBudgetRs * (multiplier.get(c.kitchenId) ?? 1)));
    }
    const boostedKitchens = [...multiplier].filter(([, m]) => m > 1).map(([k]) => k);
    if (boostedKitchens.length) {
      const reels = await this.prisma.reel.findMany({
        where: { AND: [visible, { kitchenId: { in: boostedKitchens } }] },
        select: { id: true, kitchenId: true },
        orderBy: { publishedAt: 'desc' },
        take: boostedKitchens.length * PREMIUM_REELS_PER_KITCHEN * 2,
      });
      const perKitchen = new Map<string, number>();
      for (const r of reels) {
        const n = perKitchen.get(r.kitchenId) ?? 0;
        if (n >= PREMIUM_REELS_PER_KITCHEN) continue;
        perKitchen.set(r.kitchenId, n + 1);
        score.set(r.id, Math.max(score.get(r.id) ?? 0, PREMIUM_BASE_SCORE * (multiplier.get(r.kitchenId) ?? 1)));
      }
    }
    if (!score.size) return [];

    const ranked = [...score].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([id]) => id);
    const rows = await this.prisma.reel.findMany({ where: { id: { in: ranked } }, select: REEL_SELECT });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ranked.map((id) => byId.get(id)).filter((r): r is ReelRow => !!r);
  }

  async findOne(reelId: string, userId?: string) {
    const reel = await this.prisma.reel.findFirst({
      // Same visibility rule as the feed — a reel from a kitchen that isn't
      // ACTIVE, or one the kitchen has paused, must not be reachable by id.
      where: { id: reelId, status: ReelStatus.PUBLISHED, isPaused: false, kitchen: activeKitchenWhere() },
      select: REEL_SELECT,
    });
    if (!reel) throw new NotFoundException('Reel not found');

    const engagement = await this.getEngagement(userId, [reel.id]);
    await this.trackImpressions([reel.id]);
    return this.toReel(reel, engagement);
  }

  async findForKitchen(kitchenId: string, page = 1, limit = 12, userId?: string): Promise<Paginated<any>> {
    return this.getFeed({ kitchenId, page, limit, feed: ReelFeedType.FOR_YOU }, userId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // ENGAGEMENT
  // ──────────────────────────────────────────────────────────────────────────

  async toggleLike(userId: string, reelId: string) {
    await this.assertExists(reelId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // deleteMany's count tells us atomically whether the like existed, so
        // two concurrent un-likes can't both decrement the counter.
        const removed = await tx.reelLike.deleteMany({ where: { reelId, userId } });
        if (removed.count > 0) {
          const reel = await tx.reel.update({
            where: { id: reelId },
            data: { likeCount: { decrement: 1 } },
            select: { likeCount: true, hideLikeCount: true },
          });
          return { reelId, isLiked: false, likeCount: reel.hideLikeCount ? 0 : Math.max(reel.likeCount, 0) };
        }
        await tx.reelLike.create({ data: { reelId, userId } });
        const reel = await tx.reel.update({
          where: { id: reelId },
          data: { likeCount: { increment: 1 } },
          select: { likeCount: true, hideLikeCount: true },
        });
        return { reelId, isLiked: true, likeCount: reel.hideLikeCount ? 0 : reel.likeCount };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Lost a double-tap race to a concurrent like — already liked.
        const current = await this.prisma.reel.findUnique({
          where: { id: reelId },
          select: { likeCount: true, hideLikeCount: true },
        });
        return { reelId, isLiked: true, likeCount: current?.hideLikeCount ? 0 : current?.likeCount ?? 0 };
      }
      throw error;
    }
  }

  async toggleSave(userId: string, reelId: string) {
    await this.assertExists(reelId);

    const removed = await this.prisma.reelSave.deleteMany({ where: { reelId, userId } });
    if (removed.count > 0) return { reelId, isSaved: false };

    try {
      await this.prisma.reelSave.create({ data: { reelId, userId } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
    return { reelId, isSaved: true };
  }

  /** Fire-and-forget from the player once a reel has been watched. */
  async recordView(reelId: string, ip = 'unknown') {
    await this.assertExists(reelId);
    // Public + unauthenticated, and views feed ad click stats — cap repeats per client.
    const hit = await this.rateLimit.hit(`reel:view:${ip}:${reelId}`, 5, 3600);
    if (!hit.allowed) return { reelId, recorded: false };
    await this.prisma.reel.updateMany({
      where: { id: reelId },
      data: { viewCount: { increment: 1 } },
    });
    await this.trackClick(reelId);
    return { reelId, recorded: true };
  }

  async recordShare(reelId: string, ip = 'unknown') {
    await this.assertExists(reelId);
    const hit = await this.rateLimit.hit(`reel:share:${ip}:${reelId}`, 5, 3600);
    if (!hit.allowed) return { reelId, recorded: false };
    await this.prisma.reel.updateMany({
      where: { id: reelId },
      data: { shareCount: { increment: 1 } },
    });
    return { reelId, recorded: true };
  }

  async listSaved(userId: string, page = 1, limit = 20): Promise<Paginated<any>> {
    // Saved reels that have since been unpublished/paused (or whose kitchen
    // went inactive) must not leak back into the list.
    const where: Prisma.ReelSaveWhereInput = {
      userId,
      reel: { status: ReelStatus.PUBLISHED, isPaused: false, kitchen: activeKitchenWhere() },
    };

    const [saves, total] = await Promise.all([
      this.prisma.reelSave.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: toSkip(page, limit),
        take: limit,
        select: { reel: { select: REEL_SELECT } },
      }),
      this.prisma.reelSave.count({ where }),
    ]);

    const engagement = await this.getEngagement(userId, saves.map((s) => s.reel.id));
    return paginate(saves.map((s) => this.toReel(s.reel, engagement)), page, limit, total);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  /** One round-trip for the page's likes/saves instead of two per reel. */
  private async getEngagement(userId: string | undefined, reelIds: string[]) {
    if (!userId || !reelIds.length) {
      return { liked: new Set<string>(), saved: new Set<string>() };
    }

    const [likes, saves] = await Promise.all([
      this.prisma.reelLike.findMany({
        where: { userId, reelId: { in: reelIds } },
        select: { reelId: true },
      }),
      this.prisma.reelSave.findMany({
        where: { userId, reelId: { in: reelIds } },
        select: { reelId: true },
      }),
    ]);

    return {
      liked: new Set(likes.map((l) => l.reelId)),
      saved: new Set(saves.map((s) => s.reelId)),
    };
  }

  private toReel(reel: ReelRow, engagement: { liked: Set<string>; saved: Set<string> }, sponsored = false) {
    return {
      id: reel.id,
      videoUrl: reel.videoUrl,
      thumbnailUrl: reel.thumbnailUrl,
      caption: reel.caption,
      hashtags: reel.hashtags,
      durationSec: reel.durationSec,
      publishedAt: reel.publishedAt,
      stats: {
        views: reel.viewCount,
        // A kitchen can keep the number private — never leak it, just send the flag.
        likes: reel.hideLikeCount ? 0 : reel.likeCount,
        shares: reel.shareCount,
        comments: reel.commentCount,
        viewsLabel: this.compactCount(reel.viewCount),
        likesLabel: reel.hideLikeCount ? '' : this.compactCount(reel.likeCount),
        hideLikeCount: reel.hideLikeCount,
      },
      isLiked: engagement.liked.has(reel.id),
      isSaved: engagement.saved.has(reel.id),
      isSponsored: sponsored,
      kitchen: { ...reel.kitchen, rating: ratingOrNull(reel.kitchen.rating) },
      /** Present when the reel is shoppable — renders the in-feed Add to cart CTA. */
      meal: reel.meal
        ? {
            id: reel.meal.id,
            name: reel.meal.name,
            price: reel.meal.price,
            mrp: reel.meal.mrp,
            image: reel.meal.images[0] ?? null,
            foodType: reel.meal.foodType,
            calories: reel.meal.calories,
            proteinG: reel.meal.proteinG,
            isAvailable: reel.meal.isAvailable,
          }
        : null,
    };
  }

  /** `id` is the final tiebreaker so equal sort keys paginate stably (no duplicated / skipped rows between pages). */
  private buildOrderBy(feed?: ReelFeedType): Prisma.ReelOrderByWithRelationInput[] {
    return [...this.feedSortKeys(feed), { id: 'asc' }];
  }

  private feedSortKeys(feed?: ReelFeedType): Prisma.ReelOrderByWithRelationInput[] {
    switch (feed) {
      case ReelFeedType.TRENDING:
        return [{ likeCount: 'desc' }, { viewCount: 'desc' }];
      case ReelFeedType.FOLLOWING:
        return [{ publishedAt: 'desc' }];
      case ReelFeedType.FOR_YOU:
      default:
        // Recent-but-popular: newest first, engagement breaks ties.
        return [{ publishedAt: 'desc' }, { likeCount: 'desc' }];
    }
  }

  /** 12400 → "12.4K", matching the overlay pills in the design. */
  private compactCount(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(value);
  }

  private async assertExists(reelId: string) {
    const exists = await this.prisma.reel.findFirst({
      where: { id: reelId, status: ReelStatus.PUBLISHED, isPaused: false, kitchen: activeKitchenWhere() },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Reel not found');
  }

  /** Bumps today's impression count for any served reel that has an ACTIVE ad campaign. */
  private async trackImpressions(reelIds: string[]) {
    if (!reelIds.length) return;
    const campaigns = await this.prisma.reelCampaign.findMany({
      where: { reelId: { in: reelIds }, status: ReelCampaignStatus.ACTIVE },
      select: { id: true },
    });
    if (!campaigns.length) return;

    const date = getIstCalendarDate();
    await this.prisma.$transaction(
      campaigns.map((c) =>
        this.prisma.reelCampaignDailyStat.upsert({
          where: { campaignId_date: { campaignId: c.id, date } },
          update: { impressions: { increment: 1 } },
          create: { campaignId: c.id, date, impressions: 1 },
        }),
      ),
    );
  }

  /**
   * A reel has no separate "tap" affordance distinct from watching, so an
   * explicit view (`recordView`) is the closest honest CTR analog to a click.
   */
  private async trackClick(reelId: string) {
    const campaign = await this.prisma.reelCampaign.findFirst({
      where: { reelId, status: ReelCampaignStatus.ACTIVE },
      select: { id: true },
    });
    if (!campaign) return;

    const date = getIstCalendarDate();
    await this.prisma.reelCampaignDailyStat.upsert({
      where: { campaignId_date: { campaignId: campaign.id, date } },
      update: { clicks: { increment: 1 } },
      create: { campaignId: campaign.id, date, clicks: 1 },
    });
  }
}
