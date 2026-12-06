import { activeKitchenWhere } from '../../../common/utils/demo';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { getIstTodayDateOnly, isKitchenOpenNow } from '../../../common/utils/kitchen';

/**
 * Kitchen Stories — the horizontal rail at the top of Home.
 *
 * Scoped to the viewer's **city**: a customer in Jaipur sees Jaipur kitchens.
 * `KitchenStory.city` is denormalised from the kitchen precisely so this feed
 * is a single indexed read rather than a join plus filter on every Home load.
 *
 * Stories expire 24 hours after publishing, like every other stories product —
 * which is what makes "fresh made today" mean something.
 */
/** Kitchens shown in the Home rail unless the client asks for fewer/more (max 60). */
const STORIES_RAIL_DEFAULT = 30;

@Injectable()
export class StoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * Grouped by kitchen, because the rail shows one avatar per kitchen that then
   * opens into that kitchen's stories in sequence.
   */
  async getCityFeed(city: string, userId?: string, maxKitchens = STORIES_RAIL_DEFAULT) {
    const now = new Date();
    const where: Prisma.KitchenStoryWhereInput = {
      city: { equals: city, mode: 'insensitive' },
      isActive: true,
      expiresAt: { gt: now },
      kitchen: activeKitchenWhere(),
    };
    // Bound the rail BEFORE loading rows: the kitchens with the freshest stories, then only their stories.
    const latest = await this.prisma.kitchenStory.groupBy({
      by: ['kitchenId'],
      where,
      _max: { createdAt: true },
      orderBy: { _max: { createdAt: 'desc' } },
      take: Math.min(Math.max(maxKitchens, 1), 60),
    });
    if (!latest.length) return [];
    return this.loadGroups({ ...where, kitchenId: { in: latest.map((l) => l.kitchenId) } }, userId, now);
  }

  private async loadGroups(where: Prisma.KitchenStoryWhereInput, userId: string | undefined, now: Date) {
    const todayIstDateOnly = getIstTodayDateOnly(now);

    const stories = await this.prisma.kitchenStory.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }],
      take: 400,
      select: {
        id: true,
        mediaType: true,
        mediaUrl: true,
        thumbnailUrl: true,
        caption: true,
        durationSec: true,
        viewCount: true,
        likeCount: true,
        hideLikeCount: true,
        shareCount: true,
        createdAt: true,
        expiresAt: true,
        meal: { select: { id: true, name: true, price: true, images: true, foodType: true } },
        kitchen: {
          select: {
            id: true,
            slug: true,
            username: true,
            name: true,
            logoUrl: true,
            isVerified: true,
            locality: true,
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
            holidayOverrides: {
              where: { date: todayIstDateOnly },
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
      },
    });

    const storyIds = stories.map((s) => s.id);
    const [seen, liked] = await Promise.all([this.getSeenStoryIds(userId, storyIds), this.getLikedStoryIds(userId, storyIds)]);

    // Group into one entry per kitchen, preserving publish order within each.
    const byKitchen = new Map<string, any>();
    for (const story of stories) {
      const key = story.kitchen.id;
      if (!byKitchen.has(key)) {
        byKitchen.set(key, {
          kitchen: {
            id: story.kitchen.id,
            slug: story.kitchen.slug,
            username: story.kitchen.username,
            name: story.kitchen.name,
            logoUrl: story.kitchen.logoUrl,
            isVerified: story.kitchen.isVerified,
            locality: story.kitchen.locality,
            isOpenNow:
              story.kitchen.isAcceptingOrders &&
              isKitchenOpenNow({
                opensAt: story.kitchen.opensAt,
                closesAt: story.kitchen.closesAt,
                operatingHours: story.kitchen.operatingHours,
                holidayOverride: story.kitchen.holidayOverrides?.[0] ?? null,
              }),
          },
          items: [],
        });
      }

      byKitchen.get(key).items.push({
        id: story.id,
        mediaType: story.mediaType,
        mediaUrl: story.mediaUrl,
        thumbnailUrl: story.thumbnailUrl,
        caption: story.caption,
        durationSec: story.durationSec,
        viewCount: story.viewCount,
        likeCount: story.hideLikeCount ? 0 : story.likeCount,
        hideLikeCount: story.hideLikeCount,
        shareCount: story.shareCount,
        publishedAt: story.createdAt,
        expiresAt: story.expiresAt,
        isSeen: seen.has(story.id),
        isLiked: liked.has(story.id),
        meal: story.meal
          ? {
              id: story.meal.id,
              name: story.meal.name,
              price: story.meal.price,
              image: story.meal.images[0] ?? null,
              foodType: story.meal.foodType,
            }
          : null,
      });
    }

    const groups = [...byKitchen.values()].map((group) => ({
      ...group,
      storyCount: group.items.length,
      // The ring is filled only while something is still unwatched.
      hasUnseen: group.items.some((item: any) => !item.isSeen),
      coverImage: group.items[0]?.thumbnailUrl ?? group.items[0]?.mediaUrl ?? null,
    }));

    // Kitchens with something new to show float to the front of the rail.
    groups.sort((a, b) => Number(b.hasUnseen) - Number(a.hasUnseen));
    return groups;
  }

  async getForKitchen(kitchenId: string, userId?: string) {
    const kitchen = await this.prisma.kitchen.findFirst({
      where: { id: kitchenId, ...activeKitchenWhere() },
      select: { id: true, city: true },
    });
    if (!kitchen) throw new NotFoundException('Kitchen not found');

    const now = new Date();
    const groups = await this.loadGroups(
      { kitchenId, isActive: true, expiresAt: { gt: now }, kitchen: activeKitchenWhere() },
      userId,
      now,
    );
    return groups[0] ?? { kitchen: null, items: [] };
  }

  /** Marks a story seen for this viewer and bumps its view counter once. */
  async markSeen(storyId: string, userId?: string, ip = 'unknown') {
    await this.assertLive(storyId);

    if (!userId) {
      // Anonymous views can't be de-duplicated per user, so cap them per client.
      const hit = await this.rateLimit.hit(`story:seen:${ip}:${storyId}`, 3, 3600);
      if (!hit.allowed) return { storyId, isSeen: false, recorded: false };
      await this.prisma.kitchenStory.update({
        where: { id: storyId },
        data: { viewCount: { increment: 1 } },
      });
      return { storyId, isSeen: false, recorded: true };
    }

    // Only the first view from a given customer counts, so the number means
    // "people reached" rather than "times scrubbed". The unique constraint
    // makes concurrent first-views safe: the loser is told "not recorded".
    let recorded = true;
    try {
      await this.prisma.$transaction([
        this.prisma.kitchenStoryView.create({ data: { storyId, userId } }),
        this.prisma.kitchenStory.update({
          where: { id: storyId },
          data: { viewCount: { increment: 1 } },
        }),
      ]);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        recorded = false;
      } else {
        throw error;
      }
    }

    return { storyId, isSeen: true, recorded };
  }

  private async getSeenStoryIds(userId: string | undefined, storyIds: string[]) {
    if (!userId || !storyIds.length) return new Set<string>();
    const views = await this.prisma.kitchenStoryView.findMany({
      where: { userId, storyId: { in: storyIds } },
      select: { storyId: true },
    });
    return new Set(views.map((v) => v.storyId));
  }

  private async getLikedStoryIds(userId: string | undefined, storyIds: string[]) {
    if (!userId || !storyIds.length) return new Set<string>();
    const likes = await this.prisma.kitchenStoryLike.findMany({
      where: { userId, storyId: { in: storyIds } },
      select: { storyId: true },
    });
    return new Set(likes.map((l) => l.storyId));
  }

  /**
   * Per-user toggle, same shape as `ReviewsService.toggleHelpful`.
   *
   * The read-then-write has to happen inside one interactive transaction —
   * two concurrent taps would otherwise both see "not liked yet" and both try
   * to create the like row, and the second loses to the
   * `@@unique([storyId, userId])` constraint. That race is caught below and
   * treated as "already liked" rather than left to surface as a 500.
   */
  async toggleLike(storyId: string, userId: string) {
    await this.assertLive(storyId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // deleteMany's count says atomically whether the like existed, so
        // two concurrent un-likes can't both decrement the counter.
        const removed = await tx.kitchenStoryLike.deleteMany({ where: { storyId, userId } });
        const existing = removed.count > 0;
        if (!existing) await tx.kitchenStoryLike.create({ data: { storyId, userId } });

        const updated = await tx.kitchenStory.update({
          where: { id: storyId },
          data: { likeCount: { [existing ? 'decrement' : 'increment']: 1 } },
          select: { likeCount: true, hideLikeCount: true },
        });

        return { storyId, isLiked: !existing, likeCount: updated.hideLikeCount ? 0 : Math.max(updated.likeCount, 0) };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Lost the race to a concurrent like — already liked, so report the
        // current state idempotently instead of failing the request.
        const current = await this.prisma.kitchenStory.findUnique({
          where: { id: storyId },
          select: { likeCount: true, hideLikeCount: true },
        });
        return { storyId, isLiked: true, likeCount: current?.hideLikeCount ? 0 : current?.likeCount ?? 0 };
      }
      throw error;
    }
  }

  /** Fire-and-forget counter — the app calls this right after the native share sheet opens. */
  async registerShare(storyId: string, ip = 'unknown') {
    await this.assertLive(storyId);
    const hit = await this.rateLimit.hit(`story:share:${ip}:${storyId}`, 5, 3600);
    if (!hit.allowed) {
      const current = await this.prisma.kitchenStory.findUniqueOrThrow({ where: { id: storyId }, select: { shareCount: true } });
      return { storyId, shareCount: current.shareCount };
    }

    const updated = await this.prisma.kitchenStory.update({
      where: { id: storyId },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true },
    });
    return { storyId, shareCount: updated.shareCount };
  }

  /** A story is only interactable while it is active, unexpired and its kitchen is live. */
  private async assertLive(storyId: string) {
    const story = await this.prisma.kitchenStory.findFirst({
      where: { id: storyId, isActive: true, expiresAt: { gt: new Date() }, kitchen: activeKitchenWhere() },
      select: { id: true },
    });
    if (!story) throw new NotFoundException('Story not found');
  }

  /** Used by the partner portal when a kitchen publishes. */
  buildExpiry(hours = 24): Date {
    return new Date(Date.now() + hours * 60 * 60 * 1000);
  }

  static readonly WHERE_LIVE: Prisma.KitchenStoryWhereInput = {
    isActive: true,
    expiresAt: { gt: new Date() },
  };
}
