import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { adminAgg } from '../../../common/cache/ttl-cache';
import { AdminOnly, AdminPerm, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, CSV_MAX_ROWS, csvResponse } from '../common';
import {
  AdminPaymentsService, PAYOUT_SORT, TXN_SORT, WITHDRAWAL_SORT,
} from './admin-payments.service';
import {
  ApproveWithdrawalDto, ListAdminPayoutsQuery, ListAdminWithdrawalsQuery, ListCustomerTransactionsQuery,
  ListKitchenTransactionsQuery, MarkPayoutPaidDto, PaymentsRangeQuery, RejectDto, PayoutBatchQuery,
} from './admin-payments.dto';
import { PayoutBatchService } from '../../kitchen/portal/payouts/payout-batch.service';

@AdminOnly('Payments', 'payments')
@Controller('admin/payments')
export class AdminPaymentsController {
  constructor(private readonly service: AdminPaymentsService, private readonly batches: PayoutBatchService) {}

  // ── transactions ──
  @Get('customer-transactions') @ApiAdminList({ sort: TXN_SORT, csv: true })
  async customerTransactions(@Query() q: ListCustomerTransactionsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      return csvResponse(res, 'customer-transactions', [
        { header: 'Date', value: (r: any) => r.createdAt },
        { header: 'Customer', value: (r: any) => r.user.fullName },
        { header: 'Phone', value: (r: any) => r.user.phone },
        { header: 'Type', value: (r: any) => r.type },
        { header: 'Reason', value: (r: any) => r.reason },
        { header: 'Amount', value: (r: any) => r.amountRs },
        { header: 'Balance after', value: (r: any) => r.balanceAfter },
        { header: 'Description', value: (r: any) => r.description },
        { header: 'Reference', value: (r: any) => r.reference },
      ], await this.service.customerTransactionsCsv(q, CSV_MAX_ROWS));
    }
    return this.service.customerTransactions(q);
  }

  @Get('kitchen-transactions') @ApiAdminList({ sort: TXN_SORT, csv: true })
  async kitchenTransactions(@Query() q: ListKitchenTransactionsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      return csvResponse(res, 'kitchen-transactions', [
        { header: 'Date', value: (r: any) => r.createdAt },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Type', value: (r: any) => r.type },
        { header: 'Reason', value: (r: any) => r.reason },
        { header: 'Amount', value: (r: any) => r.amountRs },
        { header: 'Balance after', value: (r: any) => r.balanceAfter },
        { header: 'Description', value: (r: any) => r.description },
        { header: 'Reference', value: (r: any) => r.reference },
      ], await this.service.kitchenTransactionsCsv(q, CSV_MAX_ROWS));
    }
    return this.service.kitchenTransactions(q);
  }

  // ── summary / COD ──
  @Get('summary')
  summary(@Query() q: PaymentsRangeQuery) { return adminAgg(`pay:summary:${q.from}:${q.to}`, () => this.service.summary(q.from, q.to)); }

  @Get('cod')
  cod(@Query() q: PaymentsRangeQuery) { return adminAgg(`pay:cod:${q.from}:${q.to}`, () => this.service.cod(q.from, q.to)); }

  // ── payouts ──
  @Get('payouts') @ApiAdminList({ sort: PAYOUT_SORT, csv: true })
  async payouts(@Query() q: ListAdminPayoutsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      return csvResponse(res, 'payouts', [
        { header: 'Requested', value: (r: any) => r.requestedAt },
        { header: 'Kitchen', value: (r: any) => r.kitchen?.name },
        { header: 'Owner', value: (r: any) => r.owner.name },
        { header: 'Phone', value: (r: any) => r.owner.phone },
        { header: 'Amount', value: (r: any) => r.amount },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'UTR', value: (r: any) => r.utr },
        { header: 'Paid at', value: (r: any) => r.paidAt },
        { header: 'Failure reason', value: (r: any) => r.failureReason },
      ], await this.service.payoutsCsv(q, CSV_MAX_ROWS));
    }
    return this.service.listPayouts(q);
  }

  @Get('payout-batches/preview')
  payoutBatchPreview(@Query() q: PayoutBatchQuery) { return this.batches.run({ weekOf: q.week ? new Date(q.week) : undefined, dryRun: true }); }

  @Post('payout-batches/run') @AdminPerm('payments:money') @AuditAction('payout.batch.run', 'Payout')
  payoutBatchRun(@Body() dto: PayoutBatchQuery) { return this.batches.run({ weekOf: dto.week ? new Date(dto.week) : undefined }); }

  @Get('payouts/:id')
  payoutDetail(@Param('id') id: string) { return this.service.payoutDetail(id); }

  @Post('payouts/:id/process') @AdminPerm('payments:money') @AuditAction('payout.process', 'Payout')
  processPayout(@Param('id') id: string) { return this.service.processPayout(id); }

  @Post('payouts/:id/mark-paid') @AdminPerm('payments:money') @AuditAction('payout.mark-paid', 'Payout')
  markPayoutPaid(@Param('id') id: string, @Body() dto: MarkPayoutPaidDto) { return this.service.markPayoutPaid(id, dto.utr); }

  @Post('payouts/:id/reject') @AdminPerm('payments:money') @AuditAction('payout.reject', 'Payout')
  rejectPayout(@Param('id') id: string, @Body() dto: RejectDto) { return this.service.rejectPayout(id, dto.reason); }

  // ── customer wallet withdrawals ──
  @Get('withdrawals') @ApiAdminList({ sort: WITHDRAWAL_SORT, csv: true })
  async withdrawals(@Query() q: ListAdminWithdrawalsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      return csvResponse(res, 'withdrawals', [
        { header: 'Requested', value: (r: any) => r.requestedAt },
        { header: 'Customer', value: (r: any) => r.user.fullName },
        { header: 'Phone', value: (r: any) => r.user.phone },
        { header: 'Amount', value: (r: any) => r.amountRs },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Paid at', value: (r: any) => r.paidAt },
        { header: 'Failure reason', value: (r: any) => r.failureReason },
      ], await this.service.withdrawalsCsv(q, CSV_MAX_ROWS));
    }
    return this.service.listWithdrawals(q);
  }

  @Get('withdrawals/:id')
  withdrawalDetail(@Param('id') id: string) { return this.service.withdrawalDetail(id); }

  @Post('withdrawals/:id/approve') @AdminPerm('payments:money') @AuditAction('withdrawal.approve.request', 'Withdrawal')
  approveWithdrawal(@Param('id') id: string, @Body() dto: ApproveWithdrawalDto) { return this.service.approveWithdrawal(id, dto.note); }

  @Post('withdrawals/:id/mark-paid') @AdminPerm('payments:money') @AuditAction('withdrawal.mark-paid.request', 'Withdrawal')
  markWithdrawalPaid(@Param('id') id: string, @Body() dto: MarkPayoutPaidDto) { return this.service.markWithdrawalPaid(id, dto.utr, dto.note); }

  @Post('withdrawals/:id/reject') @AdminPerm('payments:money') @AuditAction('withdrawal.reject.request', 'Withdrawal')
  rejectWithdrawal(@Param('id') id: string, @Body() dto: RejectDto) { return this.service.rejectWithdrawal(id, dto.reason); }
}
