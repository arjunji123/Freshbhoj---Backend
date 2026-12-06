import { Module } from '@nestjs/common';
import { AppStatusModule } from '../../platform/app-status/app-status.module';
import { LegalModule } from '../../platform/legal/legal.module';
import { AdminReportsService } from './admin-reports.service';
import { AdminAppAvailabilityController, AdminLegalController, AdminReportsController } from './admin-platform.controllers';

@Module({
  imports: [AppStatusModule, LegalModule],
  controllers: [AdminAppAvailabilityController, AdminLegalController, AdminReportsController],
  providers: [AdminReportsService],
})
export class AdminPlatformModule {}
