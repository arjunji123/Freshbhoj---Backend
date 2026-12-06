import { Module } from '@nestjs/common';
import { ReviewsModule } from '../../discovery/reviews/reviews.module';
import { KitchenAdsModule } from '../../kitchen/portal/ads/kitchen-ads.module';
import { FssaiAssistanceModule } from '../../kitchen/portal/fssai-assistance/fssai-assistance.module';
import { NotificationsModule } from '../../kitchen/portal/notifications/notifications.module';
import { SupportModule } from '../../platform/support/support.module';
import { UploadModule } from '../../../upload/upload.module';
import {
  AdminReelsController, AdminReelsService, AdminReviewsController, AdminReviewsService, AdminStoriesController, AdminStoriesService,
} from './moderation';
import {
  AdminAdsController, AdminAdsService, AdminBannersController, AdminBannersService, AdminCouponsController, AdminCouponsService,
  AdminPremiumController, AdminPremiumService, AdminReferralsController, AdminReferralsService,
} from './growth';
import {
  AdminFssaiController, AdminFssaiService, AdminNotificationsController, AdminNotificationsService, AdminSupportController,
  AdminSupportService, AdminWaitlistController, AdminWaitlistService,
} from './support';
import {
  AdminConfigController, AdminConfigService, AdminFaqsController, AdminFaqsService, AdminSystemController, AdminSystemService,
} from './system';

/**
 * Owner-admin "content" area: moderation (reels/stories/reviews), growth (coupons/banners/ads/referrals/premium),
 * support & compliance (FSSAI/escalations/waitlist/broadcast) and system (config/FAQs/health).
 */
@Module({
  imports: [ReviewsModule, KitchenAdsModule, FssaiAssistanceModule, NotificationsModule, SupportModule, UploadModule],
  controllers: [
    AdminReelsController, AdminStoriesController, AdminReviewsController,
    AdminCouponsController, AdminBannersController, AdminAdsController, AdminReferralsController, AdminPremiumController,
    AdminFssaiController, AdminSupportController, AdminWaitlistController, AdminNotificationsController,
    AdminConfigController, AdminFaqsController, AdminSystemController,
  ],
  providers: [
    AdminReelsService, AdminStoriesService, AdminReviewsService,
    AdminCouponsService, AdminBannersService, AdminAdsService, AdminReferralsService, AdminPremiumService,
    AdminFssaiService, AdminSupportService, AdminWaitlistService, AdminNotificationsService,
    AdminConfigService, AdminFaqsService, AdminSystemService,
  ],
})
export class AdminContentModule {}
