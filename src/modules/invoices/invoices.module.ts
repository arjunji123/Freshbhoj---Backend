import { Module } from '@nestjs/common';
import { InvoiceService } from './invoice.service';
import { AdminInvoiceController, CustomerInvoiceController, KitchenInvoiceController, PublicInvoiceController } from './invoices.controller';

@Module({
  controllers: [CustomerInvoiceController, KitchenInvoiceController, AdminInvoiceController, PublicInvoiceController],
  providers: [InvoiceService],
  exports: [InvoiceService],
})
export class InvoicesModule {}
