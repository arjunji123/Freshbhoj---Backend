import { Module } from '@nestjs/common';
import { AdminPaymentsController } from './admin-payments.controller';
import { AdminPaymentsService } from './admin-payments.service';
import { PayoutsModule } from '../../kitchen/portal/payouts/payouts.module';
import { CustomerWalletModule } from '../../customer/wallet/wallet.module';

@Module({
  imports: [PayoutsModule, CustomerWalletModule],
  controllers: [AdminPaymentsController],
  providers: [AdminPaymentsService],
})
export class AdminPaymentsModule {}
