import { Module } from '@nestjs/common';
import { KitchenReviewsController } from './kitchen-reviews.controller';
import { KitchenReviewsService } from './kitchen-reviews.service';

@Module({
  controllers: [KitchenReviewsController],
  providers: [KitchenReviewsService],
})
export class KitchenReviewsModule {}
