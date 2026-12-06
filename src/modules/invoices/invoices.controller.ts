import { Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount, User } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { KitchenScope } from '../../common/decorators/kitchen-scope.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { KitchenAuthGuard } from '../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { AdminOnly, AdminPerm } from '../admin/core/admin.decorators';
import { InvoiceService } from './invoice.service';

const NOSTORE = 'no-store';

@ApiTags('Customer · Orders')
@ApiBearerAuth('JWT-auth')
@Controller('customer/orders')
export class CustomerInvoiceController {
  constructor(private readonly invoices: InvoiceService) {}

  @Get(':id/invoice')
  @Header('Cache-Control', NOSTORE)
  @ApiOperation({ summary: 'Printable invoice / order receipt (HTML) for a delivered order' })
  async html(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.htmlFor(id, { userId: user.id });
  }

  @Post(':id/invoice-link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Short-lived link (15 min) that opens the invoice without an Authorization header' })
  async link(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.invoices.htmlFor(id, { userId: user.id }); // ownership + delivered checks
    return { message: 'Invoice link created', data: this.invoices.makeLink(id) };
  }
}

@ApiTags('Kitchen · Orders')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/orders')
export class KitchenInvoiceController {
  constructor(private readonly invoices: InvoiceService) {}

  @Get(':id/invoice')
  @Header('Cache-Control', NOSTORE)
  @ApiOperation({ summary: 'Kitchen copy of the invoice for a delivered order' })
  async html(@CurrentKitchenAccount() account: KitchenAccount, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.htmlFor(id, { kitchenAccountId: account.id });
  }

  @Post(':id/invoice-link')
  @HttpCode(HttpStatus.OK)
  async link(@CurrentKitchenAccount() account: KitchenAccount, @Param('id', ParseUUIDPipe) id: string) {
    await this.invoices.htmlFor(id, { kitchenAccountId: account.id });
    return { message: 'Invoice link created', data: this.invoices.makeLink(id) };
  }
}

@AdminOnly('Orders', 'orders')
@Controller('admin/orders')
export class AdminInvoiceController {
  constructor(private readonly invoices: InvoiceService) {}

  @Post(':id/invoice-link')
  @AdminPerm('orders:read')
  @HttpCode(HttpStatus.OK)
  async link(@Param('id', ParseUUIDPipe) id: string) {
    await this.invoices.htmlFor(id, null);
    return this.invoices.makeLink(id);
  }
}

@ApiTags('Invoices')
@Public()
@Controller('invoices')
export class PublicInvoiceController {
  constructor(private readonly invoices: InvoiceService) {}

  @Get(':token')
  @Header('Cache-Control', NOSTORE)
  @Header('X-Robots-Tag', 'noindex')
  @ApiOperation({ summary: 'Open an invoice from a short-lived signed link' })
  async open(@Param('token') token: string) {
    return this.invoices.htmlFor(this.invoices.verifyLink(token), null);
  }
}
