import {
  Body, Controller, Delete, Get, Injectable, Param, Patch, Post, Query, Res,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { Prisma, ReelCampaignStatus, ReelStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { ReviewsService } from '../../discovery/reviews/reviews.service';
import { AdminOnly, AdminPerm, AuditAction } from '../core/admin.decorators';
import { AdminAuditService } from '../audit/admin-audit.service';
import {
  AdminBadRequest, AdminListQueryDto, ApiAdminList, CSV_MAX_ROWS, buildOrderBy, csvResponse, dateRangeFilter, paginate,
} from '../common';
import { BoolQuery, ConfirmQuery, HideBody, ReasonBody, requireConfirm } from './content.shared';
import { revenueOf, revenueSql } from '../../../common/utils/revenue';

// ═════════════════════════════ REELS ═════════════════════════════
export class ListReelsQuery extends AdminListQueryDto {
  @IsOptional() @IsUUID() kitchenId?: string;
  @IsOptional() @IsIn(Object.values(ReelStatus)) status?: ReelStatus;
  @IsOptional() @BoolQuery() @IsIn([true, false]) paused?: boolean;
  @IsOptional() @BoolQuery() @IsIn([true, false]) sponsored?: boolean;
  /** Hidden by owner moderation. */
  @IsOptional() @BoolQuery() @IsIn([true, false]) hidden?: boolean;
}
const REEL_SORT = ['createdAt', 'publishedAt', 'viewCount', 'likeCount', 'shareCount', 'commentCount'];

@Injectable()
export class AdminReelsService {
  constructor(private readonly prisma: PrismaService) {}

  private where(q: ListReelsQuery): Prisma.ReelWhereInput {
    const range = dateRangeFilter(q.from, q.to);
    return {
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.status && { status: q.status }),
      ...(q.paused !== undefined && { isPaused: q.paused }),
      ...(q.sponsored !== undefined && { isSponsored: q.sponsored }),
      ...(q.hidden !== undefined && { moderatedAt: q.hidden ? { not: null } : null }),
      ...(range && { createdAt: range }),
      ...(q.q && {
        OR: [
          { caption: { contains: q.q, mode: 'insensitive' } },
          { hashtags: { has: q.q.replace(/^#/, '').toLowerCase() } },
          { kitchen: { name: { contains: q.q, mode: 'insensitive' } } },
        ],
      }),
    };
  }

  private static readonly SELECT = {
    id: true, kitchenId: true, mealId: true, videoUrl: true, thumbnailUrl: true, caption: true, hashtags: true,
    durationSec: true, status: true, isPaused: true, isSponsored: true, moderationReason: true, moderatedAt: true,
    viewCount: true, likeCount: true, shareCount: true, commentCount: true, publishedAt: true, createdAt: true,
    kitchen: { select: { id: true, name: true, city: true } },
  } satisfies Prisma.ReelSelect;

  private shape(r: any) {
    return { ...r, hidden: r.moderatedAt != null && r.status === ReelStatus.ARCHIVED };
  }

  async list(q: ListReelsQuery, res: any) {
    const where = this.where(q);
    const orderBy = buildOrderBy(q, REEL_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.reel.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminReelsService.SELECT });
      return csvResponse(res, 'reels', [
        { header: 'ID', value: (r: any) => r.id },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Caption', value: (r: any) => r.caption },
        { header: 'Hashtags', value: (r: any) => r.hashtags.join(' ') },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Paused', value: (r: any) => r.isPaused },
        { header: 'Sponsored', value: (r: any) => r.isSponsored },
        { header: 'Hidden', value: (r: any) => this.shape(r).hidden },
        { header: 'Views', value: (r: any) => r.viewCount },
        { header: 'Likes', value: (r: any) => r.likeCount },
        { header: 'Created', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.reel, { where, orderBy, select: AdminReelsService.SELECT }, q, (r) => this.shape(r));
  }

  async detail(id: string) {
    const reel = await this.prisma.reel.findUnique({
      where: { id },
      select: {
        ...AdminReelsService.SELECT,
        hideLikeCount: true, updatedAt: true,
        meal: { select: { id: true, name: true, price: true } },
        campaigns: {
          orderBy: { createdAt: 'desc' }, take: 20,
          select: { id: true, status: true, dailyBudgetRs: true, durationDays: true, endDate: true, createdAt: true },
        },
      },
    });
    if (!reel) throw AdminBadRequest.notFound('Reel', id);
    const [orders, saves] = await Promise.all([
      this.prisma.order.aggregate({
        where: { sourceReelId: id, status: { notIn: ['PENDING_PAYMENT', 'CANCELLED'] } },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true },
      }),
      this.prisma.reelSave.count({ where: { reelId: id } }),
    ]);
    return { ...this.shape(reel), saves, attributedOrders: orders._count._all, attributedRevenueRs: revenueOf(orders._sum) };
  }

  private async require(id: string) {
    const reel = await this.prisma.reel.findUnique({ where: { id }, select: { id: true, status: true, moderatedAt: true } });
    if (!reel) throw AdminBadRequest.notFound('Reel', id);
    return reel;
  }

  private async liveCampaigns(reelId: string) {
    return this.prisma.reelCampaign.count({
      where: { reelId, status: { in: [ReelCampaignStatus.ACTIVE, ReelCampaignStatus.PAUSED] } },
    });
  }

  async setHidden(id: string, dto: HideBody) {
    const reel = await this.require(id);
    const isHidden = reel.moderatedAt != null && reel.status === ReelStatus.ARCHIVED;
    if (dto.hidden) {
      if (!dto.reason || dto.reason.trim().length < 3) throw AdminBadRequest.invalidField('reason', 'required (min 3 chars) when hiding');
      if (isHidden) throw AdminBadRequest.conflict('Reel is already hidden');
      if (reel.status !== ReelStatus.PUBLISHED) throw AdminBadRequest.conflict(`Only a PUBLISHED reel can be hidden (this one is ${reel.status})`);
      if (await this.liveCampaigns(id)) throw AdminBadRequest.conflict('This reel has an ACTIVE/PAUSED ad campaign: stop it first (POST /admin/content/ads/:id/stop) so the unspent budget is refunded');
      await this.prisma.reel.update({
        where: { id },
        data: { status: ReelStatus.ARCHIVED, moderationReason: dto.reason.trim(), moderatedAt: new Date() },
      });
    } else {
      if (!isHidden) throw AdminBadRequest.conflict('Reel is not hidden by moderation');
      await this.prisma.reel.update({ where: { id }, data: { status: ReelStatus.PUBLISHED, moderationReason: null, moderatedAt: null } });
    }
    return this.detail(id);
  }

  async remove(id: string) {
    await this.require(id);
    if (await this.liveCampaigns(id)) throw AdminBadRequest.conflict('This reel has an ACTIVE/PAUSED ad campaign: stop it first so the unspent budget is refunded');
    await this.prisma.reel.delete({ where: { id } });
    return { ok: true };
  }
}

@AdminOnly('Content · Reels', 'moderation')
@Controller('admin/content/reels')
export class AdminReelsController {
  constructor(private readonly svc: AdminReelsService) {}

  @Get() @ApiAdminList({ sort: REEL_SORT, csv: true })
  list(@Query() q: ListReelsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Patch(':id/hidden') @AdminPerm('moderation:hide') @AuditAction('reel.hide', 'Reel')
  @ApiOperation({ summary: 'Hide/unhide via moderation. Hiding archives the reel (kitchen cannot resume it); unhide restores PUBLISHED' })
  hidden(@Param('id') id: string, @Body() dto: HideBody) { return this.svc.setHidden(id, dto); }

  @Delete(':id') @AuditAction('reel.delete', 'Reel')
  @ApiOperation({ summary: 'Permanently delete a reel (requires ?confirm=true)' })
  del(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this reel'); return this.svc.remove(id); }
}

// ═════════════════════════════ STORIES ═════════════════════════════
export class ListStoriesQuery extends AdminListQueryDto {
  @IsOptional() @IsUUID() kitchenId?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsIn(['active', 'expired', 'removed']) state?: 'active' | 'expired' | 'removed';
}
const STORY_SORT = ['createdAt', 'expiresAt', 'viewCount', 'likeCount'];

@Injectable()
export class AdminStoriesService {
  constructor(private readonly prisma: PrismaService) {}

  private static readonly SELECT = {
    id: true, kitchenId: true, mediaType: true, mediaUrl: true, thumbnailUrl: true, caption: true, city: true,
    durationSec: true, viewCount: true, likeCount: true, shareCount: true, isActive: true, expiresAt: true, createdAt: true,
    kitchen: { select: { id: true, name: true } },
  } satisfies Prisma.KitchenStorySelect;

  private shape(s: any) {
    const now = Date.now();
    const state = !s.isActive ? 'removed' : s.expiresAt.getTime() <= now ? 'expired' : 'active';
    return { ...s, state };
  }

  async list(q: ListStoriesQuery, res: any) {
    const now = new Date();
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.KitchenStoryWhereInput = {
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.city && { city: { equals: q.city, mode: 'insensitive' } }),
      ...(q.state === 'active' && { isActive: true, expiresAt: { gt: now } }),
      ...(q.state === 'expired' && { isActive: true, expiresAt: { lte: now } }),
      ...(q.state === 'removed' && { isActive: false }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ caption: { contains: q.q, mode: 'insensitive' } }, { kitchen: { name: { contains: q.q, mode: 'insensitive' } } }] }),
    };
    const orderBy = buildOrderBy(q, STORY_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.kitchenStory.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminStoriesService.SELECT });
      return csvResponse(res, 'stories', [
        { header: 'ID', value: (r: any) => r.id },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'City', value: (r: any) => r.city },
        { header: 'Caption', value: (r: any) => r.caption },
        { header: 'State', value: (r: any) => this.shape(r).state },
        { header: 'Views', value: (r: any) => r.viewCount },
        { header: 'Likes', value: (r: any) => r.likeCount },
        { header: 'Expires', value: (r: any) => r.expiresAt },
        { header: 'Created', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.kitchenStory, { where, orderBy, select: AdminStoriesService.SELECT }, q, (s) => this.shape(s));
  }

  async detail(id: string) {
    const s = await this.prisma.kitchenStory.findUnique({
      where: { id },
      select: { ...AdminStoriesService.SELECT, hideLikeCount: true, meal: { select: { id: true, name: true } } },
    });
    if (!s) throw AdminBadRequest.notFound('Story', id);
    const orders = await this.prisma.order.count({ where: { sourceStoryId: id, status: { notIn: ['PENDING_PAYMENT', 'CANCELLED'] } } });
    return { ...this.shape(s), attributedOrders: orders };
  }

  async remove(id: string) {
    const s = await this.prisma.kitchenStory.findUnique({ where: { id }, select: { isActive: true } });
    if (!s) throw AdminBadRequest.notFound('Story', id);
    if (!s.isActive) throw AdminBadRequest.conflict('Story is already removed');
    await this.prisma.kitchenStory.update({ where: { id }, data: { isActive: false } });
    return this.detail(id);
  }

  async hardDelete(id: string) {
    const s = await this.prisma.kitchenStory.findUnique({ where: { id }, select: { id: true } });
    if (!s) throw AdminBadRequest.notFound('Story', id);
    await this.prisma.kitchenStory.delete({ where: { id } });
    return { ok: true };
  }
}

@AdminOnly('Content · Stories', 'moderation')
@Controller('admin/content/stories')
export class AdminStoriesController {
  constructor(private readonly svc: AdminStoriesService) {}

  @Get() @ApiAdminList({ sort: STORY_SORT, csv: true })
  list(@Query() q: ListStoriesQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Post(':id/remove') @AdminPerm('moderation:hide') @AuditAction('story.remove', 'KitchenStory')
  @ApiOperation({ summary: 'Take a story down (isActive=false). 409 if already removed' })
  remove(@Param('id') id: string, @Body() _b: ReasonBody) { return this.svc.remove(id); }

  @Delete(':id') @AuditAction('story.delete', 'KitchenStory')
  @ApiOperation({ summary: 'Permanently delete a story (requires ?confirm=true)' })
  del(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this story'); return this.svc.hardDelete(id); }
}

// ═════════════════════════════ REVIEWS ═════════════════════════════
export class ListReviewsQuery extends AdminListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) rating?: number;
  @IsOptional() @IsUUID() kitchenId?: string;
  @IsOptional() @IsUUID() mealId?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) hidden?: boolean;
}
export class DeleteReviewQuery extends ConfirmQuery {
  @IsOptional() @IsString() reason?: string;
}
const REVIEW_SORT = ['createdAt', 'rating', 'likeCount'];

@Injectable()
export class AdminReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: ReviewsService,
    private readonly audit: AdminAuditService,
  ) {}

  private static readonly SELECT = {
    id: true, rating: true, comment: true, photos: true, tags: true, isVerified: true, likeCount: true,
    isHidden: true, hiddenReason: true, hiddenAt: true, createdAt: true, orderId: true,
    replyText: true, replyAt: true, replyUpdatedAt: true,
    user: { select: { id: true, fullName: true, phone: true } },
    kitchen: { select: { id: true, name: true } },
    meal: { select: { id: true, name: true } },
  } satisfies Prisma.ReviewSelect;

  async list(q: ListReviewsQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.ReviewWhereInput = {
      ...(q.rating && { rating: q.rating }),
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.mealId && { mealId: q.mealId }),
      ...(q.userId && { userId: q.userId }),
      ...(q.hidden !== undefined && { isHidden: q.hidden }),
      ...(range && { createdAt: range }),
      ...(q.q && { comment: { contains: q.q, mode: 'insensitive' } }),
    };
    const orderBy = buildOrderBy(q, REVIEW_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.review.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminReviewsService.SELECT });
      return csvResponse(res, 'reviews', [
        { header: 'ID', value: (r: any) => r.id },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Dish', value: (r: any) => r.meal?.name },
        { header: 'Customer', value: (r: any) => r.user.fullName },
        { header: 'Rating', value: (r: any) => r.rating },
        { header: 'Comment', value: (r: any) => r.comment },
        { header: 'Verified', value: (r: any) => r.isVerified },
        { header: 'Hidden', value: (r: any) => r.isHidden },
        { header: 'Hidden reason', value: (r: any) => r.hiddenReason },
        { header: 'Kitchen reply', value: (r: any) => r.replyText },
        { header: 'Created', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.review, { where, orderBy, select: AdminReviewsService.SELECT }, q);
  }

  async detail(id: string) {
    const r = await this.prisma.review.findUnique({
      where: { id },
      select: {
        ...AdminReviewsService.SELECT,
        updatedAt: true,
        order: { select: { id: true, orderNumber: true, status: true, totalAmount: true } },
      },
    });
    if (!r) throw AdminBadRequest.notFound('Review', id);
    return r;
  }

  async setHidden(id: string, dto: HideBody) {
    const r = await this.prisma.review.findUnique({ where: { id }, select: { id: true, isHidden: true, kitchenId: true, mealId: true } });
    if (!r) throw AdminBadRequest.notFound('Review', id);
    if (dto.hidden) {
      if (!dto.reason || dto.reason.trim().length < 3) throw AdminBadRequest.invalidField('reason', 'required (min 3 chars) when hiding');
      if (r.isHidden) throw AdminBadRequest.conflict('Review is already hidden');
      await this.prisma.review.update({ where: { id }, data: { isHidden: true, hiddenReason: dto.reason.trim(), hiddenAt: new Date() } });
    } else {
      if (!r.isHidden) throw AdminBadRequest.conflict('Review is not hidden');
      await this.prisma.review.update({ where: { id }, data: { isHidden: false, hiddenReason: null, hiddenAt: null } });
    }
    await this.reviews.recalculateRatings(r.kitchenId, r.mealId ?? undefined);
    return { ...(await this.detail(id)), kitchenRating: await this.kitchenRating(r.kitchenId) };
  }

  private kitchenRating(kitchenId: string) {
    return this.prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { rating: true, ratingCount: true } });
  }

  async remove(id: string, reason?: string) {
    const r = await this.prisma.review.findUnique({ where: { id }, select: { id: true, kitchenId: true, mealId: true, rating: true, comment: true } });
    if (!r) throw AdminBadRequest.notFound('Review', id);
    await this.prisma.review.delete({ where: { id } });
    await this.audit.log({
      action: 'review.delete.detail', entityType: 'Review', entityId: id,
      summary: `Review deleted${reason ? `: ${reason}` : ''}`,
      metadata: { reason: reason ?? null, rating: r.rating, comment: r.comment, kitchenId: r.kitchenId },
    });
    await this.reviews.recalculateRatings(r.kitchenId, r.mealId ?? undefined);
    return { ok: true, kitchenRating: await this.kitchenRating(r.kitchenId) };
  }
}

@AdminOnly('Content · Reviews', 'moderation')
@Controller('admin/content/reviews')
export class AdminReviewsController {
  constructor(private readonly svc: AdminReviewsService) {}

  @Get() @ApiAdminList({ sort: REVIEW_SORT, csv: true })
  list(@Query() q: ListReviewsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Patch(':id/hidden') @AdminPerm('moderation:hide') @AuditAction('review.hide', 'Review')
  @ApiOperation({ summary: 'Hide/unhide a review; kitchen + dish rating aggregates are recomputed excluding hidden reviews' })
  hidden(@Param('id') id: string, @Body() dto: HideBody) { return this.svc.setHidden(id, dto); }

  @Delete(':id') @AuditAction('review.delete', 'Review')
  @ApiOperation({ summary: 'Permanently delete a review (requires ?confirm=true; optional ?reason= is audited); aggregates recomputed' })
  del(@Param('id') id: string, @Query() c: DeleteReviewQuery) { requireConfirm(c, 'this review'); return this.svc.remove(id, c.reason); }
}
