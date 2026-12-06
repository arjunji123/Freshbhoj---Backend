import { Module } from '@nestjs/common';
import { AdminSubscriptionsController } from './admin-subscriptions.controller';
import { AdminSubscriptionsService } from './admin-subscriptions.service';
import { KitchenSubscriptionsModule } from '../../kitchen/portal/subscriptions/kitchen-subscriptions.module';
import { CustomerWalletModule } from '../../customer/wallet/wallet.module';

@Module({
  imports: [KitchenSubscriptionsModule, CustomerWalletModule],
  controllers: [AdminSubscriptionsController],
  providers: [AdminSubscriptionsService],
})
export class AdminSubscriptionsModule {}
