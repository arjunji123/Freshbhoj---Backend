import { Module } from '@nestjs/common';
import { KitchenProfileController } from './kitchen-profile.controller';
import { KitchenProfileService } from './kitchen-profile.service';
import { KitchenAiDraftController } from './ai-draft/ai-draft.controller';
import { KitchenAiDraftService } from './ai-draft/ai-draft.service';

@Module({
  controllers: [KitchenProfileController, KitchenAiDraftController],
  providers: [KitchenProfileService, KitchenAiDraftService],
  exports: [KitchenProfileService],
})
export class KitchenProfileModule {}
