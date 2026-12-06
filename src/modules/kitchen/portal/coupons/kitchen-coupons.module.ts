import { Module } from '@nestjs/common';
import { KitchenCouponsController } from './kitchen-coupons.controller';
import { KitchenCouponsService } from './kitchen-coupons.service';

@Module({
  controllers: [KitchenCouponsController],
  providers: [KitchenCouponsService],
})
export class KitchenCouponsModule {}
