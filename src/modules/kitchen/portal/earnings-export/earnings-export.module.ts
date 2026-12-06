import { Module } from '@nestjs/common';
import { EarningsExportController } from './earnings-export.controller';
import { EarningsExportService } from './earnings-export.service';

@Module({ controllers: [EarningsExportController], providers: [EarningsExportService] })
export class EarningsExportModule {}
