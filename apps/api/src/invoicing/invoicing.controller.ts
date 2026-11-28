import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, Public, RequirePermission, Validate } from '../common/decorators.js';
import { forbidden } from '../common/errors.js';
import { idParam, pageQuery, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';
import { CreditNotesService, QuotesService } from './documents.service.js';
import { InvoicePaymentsService } from './invoice-payments.service.js';
import { applyCreditBody, creditNoteBody, creditNoteQuery, creditRefundBody, invoiceBody, invoicePatch, invoiceQuery, paymentBody, paymentQuery, quoteBody, quotePatch, recurringBody, recurringPatch, salesStatsQuery, voidBody } from './invoice.schemas.js';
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
    private readonly prisma: PrismaService,
  ) {}

  // ------------------------------------------------------------ sales helpers (UI)
  /** Everything the document editors need to render pickers: tax rates, org defaults and (for payment takers) the receiving accounts. */
  @Get('sales/options')
  @RequirePermission('invoice:read')
  async options(@Ctx() ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [org, taxRates, banks] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true, defaultPaymentTermsDays: true, invoiceTerms: true, invoiceFooter: true } }),
      db.taxRate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, ratePercent: true, isDefault: true } }),
      ctx.permissions.has('payment:create') ? db.bankAccount.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, type: true, isDefault: true, currencyCode: true } }) : Promise.resolve([]),
    ]);
    return { currencyCode: org.baseCurrencyCode, defaultPaymentTermsDays: org.defaultPaymentTermsDays, terms: org.invoiceTerms, footer: org.invoiceFooter, taxRates, bankAccounts: banks };
  }

  @Get('sales/invoice-stats')
  @RequirePermission('invoice:read')
  @Validate({ query: salesStatsQuery })
  invoiceStats(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof salesStatsQuery>) {
    return this.invoices.stats(ctx, q);
  }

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

  /** Issues a draft (number, ledger posting, pay link) WITHOUT e-mailing the customer ("mark as sent"). */
  @Post('invoices/:id/issue')
  @HttpCode(200)
  @RequirePermission('invoice:send')
  @Validate({ params: idParam })
  @Audit('invoice.issue', 'Invoice')
  async issueInvoice(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.invoices.get(ctx, id);
    await this.invoices.issue(ctx, id);
    return this.invoices.get(ctx, id);
  }

  @Get('invoices/:id/activity')
  @RequirePermission('invoice:read')
  @Validate({ params: idParam })
  async invoiceActivity(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.invoices.get(ctx, id);
    return this.invoices.activity(ctx, id);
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
  @Validate({ query: paymentQuery })
  listPayments(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof paymentQuery>) {
    return this.payments.list(ctx, q as PageQuery & z.infer<typeof paymentQuery>);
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

  @Post('quotes/:id/accept')
  @HttpCode(200)
  @RequirePermission('quote:update')
  @Validate({ params: idParam })
  @Audit('quote.accept', 'Quote')
  acceptQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.quotes.respond(ctx, id, 'ACCEPTED');
  }

  @Post('quotes/:id/decline')
  @HttpCode(200)
  @RequirePermission('quote:update')
  @Validate({ params: idParam })
  @Audit('quote.decline', 'Quote')
  declineQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.quotes.respond(ctx, id, 'DECLINED');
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
  @Validate({ query: creditNoteQuery })
  listCreditNotes(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof creditNoteQuery>) {
    return this.creditNotes.list(ctx, q as PageQuery & z.infer<typeof creditNoteQuery>);
  }

  @Get('credit-notes/:id')
  @RequirePermission('credit_note:read')
  @Validate({ params: idParam })
  getCreditNote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.creditNotes.get(ctx, id);
  }

  @Post('credit-notes/:id/refund')
  @HttpCode(200)
  @RequirePermission('credit_note:apply', 'payment:refund')
  @Validate({ params: idParam, body: creditRefundBody })
  @Audit('credit_note.refund', 'CreditNote')
  refundCreditNote(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof creditRefundBody>) {
    return this.creditNotes.refund(ctx, id, b);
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

  @Get('recurring-invoices/:id')
  @RequirePermission('recurring_invoice:read')
  @Validate({ params: idParam })
  getRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recurring.get(ctx, id);
  }

  @Patch('recurring-invoices/:id')
  @RequirePermission('recurring_invoice:update')
  @Validate({ params: idParam, body: recurringPatch })
  @Audit('recurring_invoice.update', 'RecurringInvoice')
  updateRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof recurringPatch>) {
    return this.recurring.update(ctx, id, b);
  }

  @Get('recurring-invoices/:id/invoices')
  @RequirePermission('recurring_invoice:read', 'invoice:read')
  @Validate({ params: idParam, query: pageQuery })
  recurringHistory(@Ctx() ctx: AuthContext, @Param('id') id: string, @Query() q: PageQuery) {
    return this.recurring.history(ctx, id, q);
  }

  @Post('recurring-invoices/:id/run')
  @HttpCode(200)
  @RequirePermission('recurring_invoice:update', 'invoice:create')
  @Validate({ params: idParam })
  @Audit('recurring_invoice.run', 'RecurringInvoice')
  runRecurring(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recurring.runNow(ctx, id);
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

/** Public quote page (view, accept, decline) by unguessable token (no login). Backs /quote/[token]. */
@ApiTags('Public quotes')
@Controller('public/quotes')
export class PublicQuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':token')
  @Validate({ params: tokenParam })
  view(@Param('token') token: string) {
    return this.quotes.viewByToken(token);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':token/decline')
  @HttpCode(200)
  @Validate({ params: tokenParam })
  decline(@Param('token') token: string) {
    return this.quotes.declineByToken(token);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':token/accept')
  @HttpCode(200)
  @Validate({ params: tokenParam })
  accept(@Param('token') token: string) {
    return this.quotes.acceptByToken(token);
  }
}
