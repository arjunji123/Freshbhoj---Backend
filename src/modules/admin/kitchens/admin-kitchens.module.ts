import { Module } from '@nestjs/common';
import { KitchenOnboardingModule } from '../../kitchen/onboarding/onboarding.module';
import { AdminKitchensController } from './admin-kitchens.controller';
import { AdminKitchensService } from './admin-kitchens.service';

@Module({
  imports: [KitchenOnboardingModule],
  controllers: [AdminKitchensController],
  providers: [AdminKitchensService],
})
export class AdminKitchensModule {}
