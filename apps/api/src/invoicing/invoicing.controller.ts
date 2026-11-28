import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, Public, RequirePermission, Validate } from '../common/decorators.js';
import { forbidden } from '../common/errors.js';
import { idParam, pageQuery, type PageQuery } from '../common/pagination.js';
import { QueueService } from '../queues/queue.service.js';
import { CreditNotesService, QuotesService } from './documents.service.js';
import { InvoicePaymentsService } from './invoice-payments.service.js';
import { applyCreditBody, creditNoteBody, invoiceBody, invoicePatch, invoiceQuery, paymentBody, quoteBody, quotePatch, recurringBody, voidBody } from './invoice.schemas.js';
import { InvoicesService } from './invoices.service.js';
import { PdfService } from './pdf.service.js';
import { RecurringService } from './recurring.service.js';

const refundBody = z.object({ amount: z.string().regex(/^\d+(\.\d{1,4})?$/), bankAccountId: z.string().optional(), reason: z.string().max(300).optional() });
const quoteQuery = pageQuery.extend({ status: z.string().optional(), contactId: z.string().optional() });

@ApiTags('Sales')
@Controller()
export class InvoicingController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly payments: InvoicePaymentsService,
    private readonly quotes: QuotesService,
    private readonly creditNotes: CreditNotesService,
    private readonly recurring: RecurringService,
    private readonly pdf: PdfService,
    private readonly queues: QueueService,
  ) {}

  // ------------------------------------------------------------ invoices
  @Get('invoices')
  @RequirePermission('invoice:read')
  @Validate({ query: invoiceQuery })
  listInvoices(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof invoiceQuery>) {
    return this.invoices.list(ctx, q as PageQuery & z.infer<typeof invoiceQuery>);
  }

  @Post('invoices')
  @RequirePermission('invoice:create')
  @Validate({ body: invoiceBody })
  @Audit('invoice.create', 'Invoice')
  createInvoice(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof invoiceBody>) {
    if (b.issue && !ctx.permissions.has('invoice:send')) throw forbidden('MISSING_PERMISSION', 'Missing permission: invoice:send (required to issue immediately)');
    return this.invoices.create(ctx, b, { source: ctx.apiKeyId ? 'API' : 'MANUAL' });
  }

  @Get('invoices/:id')
  @RequirePermission('invoice:read')
  @Validate({ params: idParam })
  getInvoice(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.invoices.get(ctx, id);
  }

  @Patch('invoices/:id')
  @RequirePermission('invoice:update')
  @Validate({ params: idParam, body: invoicePatch })
  @Audit('invoice.update', 'Invoice')
  updateInvoice(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof invoicePatch>) {
    return this.invoices.update(ctx, id, b);
  }

  @Post('invoices/:id/send')
  @HttpCode(200)
  @RequirePermission('invoice:send')
  @Validate({ params: idParam })
  @Audit('invoice.send', 'Invoice')
  sendInvoice(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.invoices.send(ctx, id);
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequirePermission('invoice:void')
  @Validate({ params: idParam, body: voidBody })
  @Audit('invoice.void', 'Invoice')
  voidInvoice(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof voidBody>) {
    return this.invoices.void(ctx, id, b.reason);
  }

  @Get('invoices/:id/pdf')
  @RequirePermission('invoice:read')
  @Validate({ params: idParam })
  @Header('Content-Type', 'application/pdf')
  async invoicePdf(@Ctx() ctx: AuthContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await this.invoices.get(ctx, id); // tenant + (for CLIENT) ownership check via tenant client
    const { buffer, filename } = await this.pdf.invoicePdf(ctx.orgId, id);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(buffer);
  }

  /** Heavy/batch path: render asynchronously on the pdf queue (result stored as a FileAsset). */
  @Post('invoices/:id/pdf-jobs')
  @HttpCode(202)
  @RequirePermission('invoice:read')
  @Validate({ params: idParam })
  async queuePdf(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.invoices.get(ctx, id);
    const job = await this.queues.add('pdf', 'invoice', { organizationId: ctx.orgId, invoiceId: id }, { attempts: 3 });
    return { status: 'queued', jobId: job?.id ?? null };
  }

  @Post('invoices/:id/payments')
  @RequirePermission('payment:create')
  @Validate({ params: idParam, body: paymentBody })
  @Audit('payment.create', 'Payment')
  recordPayment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof paymentBody>) {
    return this.payments.record(ctx, id, b);
  }

  // ------------------------------------------------------------ payments
  @Get('payments')
  @RequirePermission('payment:read')
  @Validate({ query: pageQuery })
  listPayments(@Ctx() ctx: AuthContext, @Query() q: PageQuery) {
    return this.payments.list(ctx, q);
  }

  @Post('payments/:id/refund')
  @RequirePermission('payment:refund')
  @Validate({ params: idParam, body: refundBody })
  @Audit('payment.refund', 'Payment')
  refund(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof refundBody>) {
    return this.payments.refund(ctx, id, b);
  }

  // ------------------------------------------------------------ quotes
  @Get('quotes')
  @RequirePermission('quote:read')
  @Validate({ query: quoteQuery })
  listQuotes(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof quoteQuery>) {
    return this.quotes.list(ctx, q as PageQuery & z.infer<typeof quoteQuery>);
  }

  @Post('quotes')
  @RequirePermission('quote:create')
  @Validate({ body: quoteBody })
  @Audit('quote.create', 'Quote')
  createQuote(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof quoteBody>) {
    return this.quotes.create(ctx, b);
  }

  @Get('quotes/:id')
  @RequirePermission('quote:read')
  @Validate({ params: idParam })
  getQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.quotes.get(ctx, id);
  }

  @Patch('quotes/:id')
  @RequirePermission('quote:update')
  @Validate({ params: idParam, body: quotePatch })
  @Audit('quote.update', 'Quote')
  updateQuote(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof quotePatch>) {
    return this.quotes.update(ctx, id, b);
  }

  @Post('quotes/:id/send')
  @HttpCode(200)
  @RequirePermission('quote:send')
  @Validate({ params: idParam })
  @Audit('quote.send', 'Quote')
  sendQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.quotes.send(ctx, id);
  }

  @Post('quotes/:id/convert')
  @RequirePermission('quote:convert', 'invoice:create')
  @Validate({ params: idParam })
  @Audit('quote.convert', 'Quote')
  convertQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.quotes.convert(ctx, id);
  }

  // ------------------------------------------------------------ credit notes
  @Get('credit-notes')
  @RequirePermission('credit_note:read')
  @Validate({ query: pageQuery })
  listCreditNotes(@Ctx() ctx: AuthContext, @Query() q: PageQuery) {
    return this.creditNotes.list(ctx, q);
  }

  @Post('credit-notes')
  @RequirePermission('credit_note:create')
  @Validate({ body: creditNoteBody })
  @Audit('credit_note.create', 'CreditNote')
  createCreditNote(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof creditNoteBody>) {
    return this.creditNotes.create(ctx, b);
  }

  @Post('credit-notes/:id/issue')
  @HttpCode(200)
  @RequirePermission('credit_note:update')
  @Validate({ params: idParam })
  @Audit('credit_note.issue', 'CreditNote')
  issueCreditNote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.creditNotes.issue(ctx, id);
  }

  @Post('credit-notes/:id/apply')
  @HttpCode(200)
  @RequirePermission('credit_note:apply')
  @Validate({ params: idParam, body: applyCreditBody })
  @Audit('credit_note.apply', 'CreditNote')
  applyCreditNote(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof applyCreditBody>) {
    return this.creditNotes.apply(ctx, id, b);
  }

  // ------------------------------------------------------------ recurring invoices
  @Get('recurring-invoices')
  @RequirePermission('recurring_invoice:read')
  @Validate({ query: pageQuery })
  listRecurring(@Ctx() ctx: AuthContext, @Query() q: PageQuery) {
    return this.recurring.list(ctx, q);
  }

  @Post('recurring-invoices')
  @RequirePermission('recurring_invoice:create')
  @Validate({ body: recurringBody })
  @Audit('recurring_invoice.create', 'RecurringInvoice')
  createRecurring(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof recurringBody>) {
    return this.recurring.create(ctx, b);
  }

  @Post('recurring-invoices/:id/pause')
  @HttpCode(200)
  @RequirePermission('recurring_invoice:update')
  @Validate({ params: idParam })
  pauseRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recurring.setStatus(ctx, id, 'PAUSED');
  }

  @Post('recurring-invoices/:id/resume')
  @HttpCode(200)
  @RequirePermission('recurring_invoice:update')
  @Validate({ params: idParam })
  resumeRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recurring.setStatus(ctx, id, 'ACTIVE');
  }

  @Post('recurring-invoices/:id/cancel')
  @HttpCode(200)
  @RequirePermission('recurring_invoice:delete')
  @Validate({ params: idParam })
  cancelRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recurring.setStatus(ctx, id, 'CANCELLED');
  }
}

const tokenParam = z.object({ token: z.string().min(20).max(100) });

/** Public quote acceptance by unguessable token (no login). */
@ApiTags('Public quotes')
@Controller('public/quotes')
export class PublicQuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':token/accept')
  @HttpCode(200)
  @Validate({ params: tokenParam })
  accept(@Param('token') token: string) {
    return this.quotes.acceptByToken(token);
  }
}
