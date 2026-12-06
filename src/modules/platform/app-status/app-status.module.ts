import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppStatusController } from './app-status.controller';
import { AppStatusService } from './app-status.service';
import { MaintenanceGuard } from './maintenance.guard';

@Module({
  controllers: [AppStatusController],
  providers: [AppStatusService, { provide: APP_GUARD, useClass: MaintenanceGuard }],
  exports: [AppStatusService],
})
export class AppStatusModule {}
