import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly } from '../core/admin.decorators';
import { ApiAdminList, csvResponse } from '../common';
import { AdminLedgerService } from './admin-ledger.service';
import { LEDGER_SORT, ListLedgerQuery } from './admin-ledger.dto';

@AdminOnly('Ledger', 'ledger')
@Controller('admin/ledger')
export class AdminLedgerController {
  constructor(private readonly svc: AdminLedgerService) {}

  @Get()
  @ApiOperation({ summary: 'Cross-user ledger: customer wallet + coins + kitchen wallet. Filters: source, type, reason, userId, kitchenId, amountMin/Max, from/to, q' })
  @ApiAdminList({ sort: LEDGER_SORT, csv: true })
  async list(@Query() q: ListLedgerQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const { items } = await this.svc.list(q, true);
      return csvResponse(res, 'ledger', [
        { header: 'When (UTC)', value: (r) => r.createdAt }, { header: 'Source', value: (r) => r.source }, { header: 'Type', value: (r) => r.type },
        { header: 'Reason', value: (r) => r.reason }, { header: 'Amount', value: (r) => r.amount }, { header: 'Unit', value: (r) => r.unit },
        { header: 'Who', value: (r) => r.subject.name }, { header: 'Subject id', value: (r) => r.subject.id },
        { header: 'Description', value: (r) => r.description }, { header: 'Admin note', value: (r) => r.note },
      ], items);
    }
    return this.svc.list(q);
  }
}
