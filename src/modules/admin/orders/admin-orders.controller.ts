import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { AdminOnly, AdminPerm, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, CSV_MAX_ROWS, csvResponse } from '../common';
import { AdminOrdersService, ORDER_SORT } from './admin-orders.service';
import {
  AdminCancelOrderDto, AdminOrderNoteDto, AdminOrderStatusDto, AdminRefundDto, ListAdminOrdersQuery,
} from './admin-orders.dto';

@AdminOnly('Orders', 'orders')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly service: AdminOrdersService) {}

  @Get() @ApiAdminList({ sort: Object.keys(ORDER_SORT), csv: true })
  async list(@Query() q: ListAdminOrdersQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const rows = await this.service.csvRows(q, CSV_MAX_ROWS);
      return csvResponse(res, 'orders', [
        { header: 'Order', value: (r: any) => r.orderNumber },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Customer', value: (r: any) => r.customer.fullName },
        { header: 'Phone', value: (r: any) => r.customer.phone },
        { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Payment method', value: (r: any) => r.paymentMethod },
        { header: 'Payment status', value: (r: any) => r.paymentStatus },
        { header: 'Items', value: (r: any) => r.itemsCount },
        { header: 'Subtotal', value: (r: any) => r.itemsTotal },
        { header: 'Discount', value: (r: any) => r.discount },
        { header: 'GST', value: (r: any) => r.taxes },
        { header: 'Delivery fee', value: (r: any) => r.deliveryFee },
        { header: 'Tip (pass-through to kitchen)', value: (r: any) => r.tipAmount },
        { header: 'Total paid (incl. tip)', value: (r: any) => r.totalAmount },
        { header: 'Revenue (excl. tip)', value: (r: any) => r.totalAmount - r.tipAmount },
        { header: 'Coupon', value: (r: any) => r.couponCode },
        { header: 'Placed at', value: (r: any) => r.placedAt },
        { header: 'Delivered at', value: (r: any) => r.deliveredAt },
      ], rows);
    }
    return this.service.list(q);
  }

  @Get('stats')
  stats() { return this.service.stats(); }

  @Post('scheduled/promote') @AuditAction('order.scheduled.promote', 'Order')
  promoteScheduled() { return this.service.promoteScheduled(); }

  @Get(':id')
  detail(@Param('id') id: string) { return this.service.detail(id); }

  @Post(':id/cancel') @AuditAction('order.cancel', 'Order')
  cancel(@Param('id') id: string, @Body() dto: AdminCancelOrderDto) { return this.service.cancel(id, dto); }

  @Post(':id/status') @AuditAction('order.status', 'Order')
  status(@Param('id') id: string, @Body() dto: AdminOrderStatusDto) { return this.service.setStatus(id, dto); }

  @Post(':id/refund') @AdminPerm('orders:money') @AuditAction('order.refund', 'Order')
  refund(@Param('id') id: string, @Body() dto: AdminRefundDto) { return this.service.refund(id, dto); }

  @Post(':id/note') @AuditAction('order.note.request', 'Order')
  note(@Param('id') id: string, @Body() dto: AdminOrderNoteDto) { return this.service.addNote(id, dto); }
}
