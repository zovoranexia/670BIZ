import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { CreditNotesService, QuotesService } from './documents.service.js';
import { InvoicePaymentsService } from './invoice-payments.service.js';
import { InvoicesService } from './invoices.service.js';
import { InvoicingController, PublicQuotesController } from './invoicing.controller.js';
import { PdfService } from './pdf.service.js';
import { DunningService, RecurringService } from './recurring.service.js';

@Module({
  imports: [AccountingModule],
  controllers: [InvoicingController, PublicQuotesController],
  providers: [InvoicesService, InvoicePaymentsService, QuotesService, CreditNotesService, RecurringService, DunningService, PdfService],
  exports: [InvoicesService, InvoicePaymentsService, QuotesService, CreditNotesService, RecurringService, DunningService, PdfService],
})
export class InvoicingModule {}
