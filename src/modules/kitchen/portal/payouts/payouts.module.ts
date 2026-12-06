import { Module } from '@nestjs/common';
import { PayoutsController } from './payouts.controller';
import { PayoutsAdminController } from './payouts-admin.controller';
import { PayoutsService } from './payouts.service';
import { PayoutBatchService } from './payout-batch.service';
import { CronController } from './cron.controller';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [PayoutsController, PayoutsAdminController, CronController],
  providers: [PayoutsService, PayoutBatchService],
  exports: [PayoutsService, PayoutBatchService],
})
export class PayoutsModule {}
