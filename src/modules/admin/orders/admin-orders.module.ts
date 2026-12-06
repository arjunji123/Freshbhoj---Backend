import { Module } from '@nestjs/common';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminOrdersService } from './admin-orders.service';
import { OrdersModule } from '../../customer/orders/orders.module';
import { CustomerWalletModule } from '../../customer/wallet/wallet.module';

@Module({
  imports: [OrdersModule, CustomerWalletModule],
  controllers: [AdminOrdersController],
  providers: [AdminOrdersService],
  exports: [AdminOrdersService],
})
export class AdminOrdersModule {}
