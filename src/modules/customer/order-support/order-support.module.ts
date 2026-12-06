import { Module } from '@nestjs/common';
import { NotificationsModule } from '../../kitchen/portal/notifications/notifications.module';
import { OrderSupportController } from './order-support.controller';
import { OrderSupportService } from './order-support.service';

@Module({
  imports: [NotificationsModule],
  controllers: [OrderSupportController],
  providers: [OrderSupportService],
  exports: [OrderSupportService],
})
export class OrderSupportModule {}
