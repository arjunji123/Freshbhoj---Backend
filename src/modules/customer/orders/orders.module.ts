import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderMessagesController } from './order-messages.controller';
import { OrderMessagesService } from './order-messages.service';
import { ScheduledOrdersCronController } from './scheduled-orders-cron.controller';
import { OrdersCleanupService } from './orders-cleanup.service';
import { CartModule } from '../cart/cart.module';
import { CouponsModule } from '../../platform/coupons/coupons.module';
import { ReferralModule } from '../../platform/referral/referral.module';
import { AddressesModule } from '../addresses/addresses.module';
import { NotificationsModule } from '../../kitchen/portal/notifications/notifications.module';
import { CustomerWalletModule } from '../wallet/wallet.module';

@Module({
  imports: [CartModule, CouponsModule, ReferralModule, AddressesModule, NotificationsModule, CustomerWalletModule],
  controllers: [OrdersController, OrderMessagesController, ScheduledOrdersCronController],
  providers: [OrdersService, OrderMessagesService, OrdersCleanupService],
  exports: [OrdersService],
})
export class OrdersModule {}
