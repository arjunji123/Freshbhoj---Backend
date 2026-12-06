import { Global, Module } from '@nestjs/common';
import { CustomerDevicesController, KitchenDevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { PushService } from './push.service';

/** Global so any module can inject PushService without importing this one. */
@Global()
@Module({
  controllers: [CustomerDevicesController, KitchenDevicesController],
  providers: [PushService, DevicesService],
  exports: [PushService, DevicesService],
})
export class PushModule {}
