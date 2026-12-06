import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount } from '@prisma/client';
import { Matches } from 'class-validator';
import { KitchenAuthGuard } from '../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { KitchenScope } from '../../../../common/decorators/kitchen-scope.decorator';
import { EarningsExportService } from './earnings-export.service';

export class EarningsExportQuery {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a date like 2026-11-01' })
  from!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a date like 2026-11-30' })
  to!: string;
}

@ApiTags('Kitchen · Payouts')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/earnings-export')
export class EarningsExportController {
  constructor(private readonly service: EarningsExportService) {}

  @Get()
  @ApiOperation({
    summary: 'Earnings + paid payouts for a date range (IST, max 1 year): rows, totals and CSV text',
    description: 'Net amount per order uses the commission % frozen on that order. The `csv` field is ready to save/share as `filename`.',
  })
  async export(@CurrentKitchenAccount() account: KitchenAccount, @Query() q: EarningsExportQuery) {
    return { message: 'Export ready', data: await this.service.export(account.id, q.from, q.to) };
  }
}
