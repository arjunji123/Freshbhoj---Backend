import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../../prisma/prisma.service';
import { paginate, toSkip } from '../../../../common/dto/pagination.dto';
import { containsProfanity } from '../../../../common/utils/profanity';
import { PushService } from '../../../platform/push/push.service';
import { KitchenReviewsQueryDto } from './dto/kitchen-reviews.dto';

/** A kitchen's view of the reviews on its own dishes, plus one public reply per review. */
@Injectable()
export class KitchenReviewsService {
  constructor(private readonly prisma: PrismaService, private readonly push: PushService) {}

  async list(accountId: string, q: KitchenReviewsQueryDto) {
    const kitchen = await this.requireKitchen(accountId);
    const page = q.page ?? 1;
    const limit = q.limit ?? 10;
    // Hidden reviews are an admin decision - the kitchen does not see (or reply to) them.
    const where = {
      kitchenId: kitchen.id,
      isHidden: false,
      ...(q.unreplied && { replyText: null }),
      ...(q.rating && { rating: q.rating }),
    };
    const [rows, total, unreplied] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: toSkip(page, limit),
        take: limit,
        select: {
          id: true, rating: true, comment: true, tags: true, photos: true, isVerified: true, createdAt: true,
          replyText: true, replyAt: true, replyUpdatedAt: true,
          user: { select: { fullName: true } },
          meal: { select: { id: true, name: true } },
        },
      }),
      this.prisma.review.count({ where }),
      this.prisma.review.count({ where: { kitchenId: kitchen.id, isHidden: false, replyText: null } }),
    ]);
    const items = rows.map(({ user, ...r }) => ({ ...r, customerName: user?.fullName ?? 'FreshBhoj customer' }));
    return { ...paginate(items, page, limit, total), unrepliedCount: unreplied };
  }

  /** Create or edit the reply (PUT semantics: one reply per review). */
  async setReply(accountId: string, reviewId: string, text: string) {
    const kitchen = await this.requireKitchen(accountId);
    const review = await this.requireOwnReview(kitchen.id, reviewId);
    if (review.isHidden) throw new BadRequestException('This review was hidden by FreshBhoj and cannot be replied to');
    const clean = text.trim();
    if (clean.length < 2) throw new BadRequestException('Reply must be at least 2 characters');
    if (containsProfanity(clean)) throw new BadRequestException('Please keep your reply polite - it is public and shown next to the review.');
    const now = new Date();
    // Guarded on isHidden so a concurrent admin hide wins over a reply.
    const res = await this.prisma.review.updateMany({
      where: { id: reviewId, kitchenId: kitchen.id, isHidden: false },
      data: { replyText: clean, replyAt: review.replyAt ?? now, replyUpdatedAt: now },
    });
    if (res.count === 0) throw new BadRequestException('This review is no longer available for replies');
    // Only the first reply pings the customer; later edits stay quiet.
    if (!review.replyAt) {
      const full = await this.prisma.review.findUnique({ where: { id: reviewId }, select: { userId: true, kitchen: { select: { name: true } } } });
      if (full) {
        this.push.notifyUser(full.userId, 'ORDER', {
          title: `${full.kitchen.name} replied to your review`,
          body: clean.length > 140 ? `${clean.slice(0, 137)}...` : clean,
          deepLink: '/notifications',
          data: { type: 'REVIEW_REPLY', reviewId, kitchenId: kitchen.id },
        });
      }
    }
    return this.reply(reviewId);
  }

  async removeReply(accountId: string, reviewId: string) {
    const kitchen = await this.requireKitchen(accountId);
    await this.requireOwnReview(kitchen.id, reviewId);
    await this.prisma.review.updateMany({
      where: { id: reviewId, kitchenId: kitchen.id },
      data: { replyText: null, replyAt: null, replyUpdatedAt: null },
    });
    return { id: reviewId, removed: true };
  }

  private async reply(reviewId: string) {
    return this.prisma.review.findUniqueOrThrow({
      where: { id: reviewId },
      select: { id: true, replyText: true, replyAt: true, replyUpdatedAt: true },
    });
  }

  private async requireOwnReview(kitchenId: string, reviewId: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      select: { id: true, kitchenId: true, isHidden: true, replyAt: true },
    });
    if (!review) throw new NotFoundException('Review not found');
    if (review.kitchenId !== kitchenId) throw new ForbiddenException('This review is not on your kitchen');
    return review;
  }

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId }, select: { id: true } });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');
    return kitchen;
  }
}
