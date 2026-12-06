import { Module } from '@nestjs/common';
import { AdminBroadcastsController } from './admin-broadcasts.controller';
import { BroadcastAudienceService } from './broadcast-audience.service';
import { BroadcastsService } from './broadcasts.service';
import { CronBroadcastsController } from './cron-broadcasts.controller';

@Module({
  controllers: [AdminBroadcastsController, CronBroadcastsController],
  providers: [BroadcastsService, BroadcastAudienceService],
  exports: [BroadcastsService],
})
export class AdminBroadcastsModule {}
