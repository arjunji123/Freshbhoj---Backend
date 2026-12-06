import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, CSV_MAX_ROWS, csvResponse } from '../common';
import { AdminSubscriptionsService, PLAN_SORT, SUB_SORT } from './admin-subscriptions.service';
import {
  AdminCancelSubscriptionDto, AdminPauseDto, AdminPlanActiveDto, AdminSkipDeliveryDto,
  ListAdminPlansQuery, ListAdminSubscriptionsQuery,
} from './admin-subscriptions.dto';

@AdminOnly('Subscriptions', 'subscriptions')
@Controller('admin/subscriptions')
export class AdminSubscriptionsController {
  constructor(private readonly service: AdminSubscriptionsService) {}

  @Get() @ApiAdminList({ sort: SUB_SORT, csv: true })
  async list(@Query() q: ListAdminSubscriptionsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      return csvResponse(res, 'subscriptions', [
        { header: 'Plan', value: (r: any) => r.planName },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Customer', value: (r: any) => r.customer.fullName },
        { header: 'Phone', value: (r: any) => r.customer.phone },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Billing cycle', value: (r: any) => r.billingCycle },
        { header: 'Price per cycle', value: (r: any) => r.pricePerCycle },
        { header: 'Payment', value: (r: any) => r.paymentMethod },
        { header: 'Start date', value: (r: any) => r.startDate },
        { header: 'Deliveries scheduled', value: (r: any) => r.deliveries.scheduled },
        { header: 'Deliveries dispatched', value: (r: any) => r.deliveries.dispatched },
        { header: 'Deliveries skipped', value: (r: any) => r.deliveries.skipped },
        { header: 'Total billed', value: (r: any) => r.billing.totalBilled },
        { header: 'Created', value: (r: any) => r.createdAt },
      ], await this.service.csvRows(q, CSV_MAX_ROWS));
    }
    return this.service.list(q);
  }

  @Get('plans') @ApiAdminList({ sort: PLAN_SORT })
  plans(@Query() q: ListAdminPlansQuery) { return this.service.plans(q); }

  @Patch('plans/:id/active') @AuditAction('subscription-plan.set-active', 'SubscriptionPlan')
  setPlanActive(@Param('id') id: string, @Body() dto: AdminPlanActiveDto) { return this.service.setPlanActive(id, dto); }

  @Get(':id')
  detail(@Param('id') id: string) { return this.service.detail(id); }

  @Post(':id/pause') @AuditAction('subscription.pause', 'Subscription')
  pause(@Param('id') id: string, @Body() dto: AdminPauseDto) { return this.service.pause(id, dto); }

  @Post(':id/resume') @AuditAction('subscription.resume', 'Subscription')
  resume(@Param('id') id: string) { return this.service.resume(id); }

  @Post(':id/cancel') @AuditAction('subscription.cancel', 'Subscription')
  cancel(@Param('id') id: string, @Body() dto: AdminCancelSubscriptionDto) { return this.service.cancel(id, dto); }

  @Post(':id/deliveries/:date/skip') @AuditAction('subscription.skip-delivery', 'Subscription')
  skip(@Param('id') id: string, @Param('date') date: string, @Body() dto: AdminSkipDeliveryDto) {
    return this.service.skipDelivery(id, date, dto);
  }
}
