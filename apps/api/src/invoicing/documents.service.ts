import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { computeTotals, D, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { applyCreditBody, creditNoteBody, creditRefundBody, quoteBody, quotePatch } from './invoice.schemas.js';
import { addDays, InvoicesService } from './invoices.service.js';

@Injectable()
export class QuotesService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly numbering: NumberingService,
    private readonly crypto: CryptoService,
    private readonly mail: MailService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  async create(ctx: AuthContext, dto: z.infer<typeof quoteBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const contact = await db.contact.findFirst({ where: { id: dto.contactId, deletedAt: null } });
    if (!contact) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    const lines = await this.invoices.prepareLines(db, dto.lines);
    const totals = computeTotals(lines);
    const issueDate = toDate(dto.issueDate ?? todayStr());
    if (dto.expiryDate && toDate(dto.expiryDate) < issueDate) throw badRequest('INVALID_EXPIRY_DATE', 'The expiry date cannot be before the issue date');
    const quote = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'QUOTE', issueDate);
      return tx.quote.create({
        data: { number, contactId: contact.id, status: 'DRAFT', issueDate, expiryDate: dto.expiryDate ? toDate(dto.expiryDate) : addDays(issueDate, 30), currencyCode: dto.currencyCode ?? org.baseCurrencyCode, reference: dto.reference, notes: dto.notes, terms: dto.terms, subtotal: totals.subtotal, discountTotal: totals.discountTotal, taxTotal: totals.taxTotal, total: totals.total, createdById: ctx.userId,
          lines: { create: lines.map((l, i) => ({ position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineDiscount: l.lineDiscount, lineTax: l.lineTax, lineTotal: l.lineTotal })) } } as never,
        include: { lines: true },
      });
    });
    return quote;
  }

  async update(ctx: AuthContext, id: string, dto: z.infer<typeof quotePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const q = await db.quote.findUnique({ where: { id } });
    if (!q) throw notFound('Quote');
    if (q.status !== 'DRAFT') throw conflict('QUOTE_NOT_DRAFT', 'Only draft quotes can be edited');
    const data: Record<string, unknown> = {};
    if (dto.issueDate) data.issueDate = toDate(dto.issueDate);
    if (dto.expiryDate) data.expiryDate = toDate(dto.expiryDate);
    const finalIssue = (data.issueDate as Date | undefined) ?? q.issueDate;
    const finalExpiry = (data.expiryDate as Date | undefined) ?? q.expiryDate;
    if (finalExpiry && finalExpiry < finalIssue) throw badRequest('INVALID_EXPIRY_DATE', 'The expiry date cannot be before the issue date');
    for (const k of ['reference', 'notes', 'terms'] as const) if (dto[k] !== undefined) data[k] = dto[k];
    if (dto.lines) {
      const lines = await this.invoices.prepareLines(db, dto.lines);
      const t = computeTotals(lines);
      Object.assign(data, { subtotal: t.subtotal, discountTotal: t.discountTotal, taxTotal: t.taxTotal, total: t.total });
      await db.$transaction(async (tx) => {
        await tx.quoteLine.deleteMany({ where: { quoteId: id } });
        await tx.quoteLine.createMany({ data: lines.map((l, i) => ({ quoteId: id, position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineDiscount: l.lineDiscount, lineTax: l.lineTax, lineTotal: l.lineTotal })) as never });
        await tx.quote.update({ where: { id }, data });
      });
    } else await db.quote.update({ where: { id }, data });
    return this.get(ctx, id);
  }

  async get(ctx: AuthContext, id: string) {
    const q = await this.prisma.tenant(ctx.orgId).quote.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } }, contact: { select: { id: true, name: true, email: true } } } });
    if (!q) throw notFound('Quote');
    return { ...q, publicUrl: q.publicToken ? `${this.env.APP_URL}/quote/${q.publicToken}` : null };
  }

  async list(ctx: AuthContext, q: PageQuery & { status?: string; contactId?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = { ...(q.status ? { status: q.status as never } : {}), ...(q.contactId ? { contactId: q.contactId } : {}), ...(ctx.contactIds ? { contactId: { in: [...ctx.contactIds] }, status: { not: 'DRAFT' as never } } : {}), ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' as const } }, { contact: { name: { contains: q.q, mode: 'insensitive' as const } } }] } : {}) };
    const [items, total] = await Promise.all([db.quote.findMany({ where, orderBy: { createdAt: 'desc' }, include: { contact: { select: { id: true, name: true } } }, ...skipTake(q) }), db.quote.count({ where })]);
    return paged(items, total, q);
  }

  async send(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const q = await db.quote.findUnique({ where: { id }, include: { contact: true } });
    if (!q) throw notFound('Quote');
    if (!['DRAFT', 'SENT', 'VIEWED'].includes(q.status)) throw conflict('QUOTE_FINAL', `A ${q.status.toLowerCase()} quote cannot be sent`);
    const token = q.publicToken ?? this.crypto.token(32);
    await db.quote.update({ where: { id }, data: { status: 'SENT', publicToken: token, sentAt: new Date() } });
    if (q.contact.email) {
      const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, defaultLocale: true } });
      await this.mail.enqueue({ organizationId: ctx.orgId, to: q.contact.email, templateKey: 'quote.send', locale: q.contact.preferredLocale ?? org.defaultLocale, entityType: 'Quote', entityId: id, vars: { contact: { name: q.contact.name }, org: { name: org.name }, quote: { number: q.number, url: `${this.env.APP_URL}/quote/${token}` } } });
    }
    return this.get(ctx, id);
  }

  /**
   * Public view by unguessable token (backs the /quote/[token] page). Exposes only what the customer needs;
   * the first view moves a SENT quote to VIEWED. Unknown tokens and drafts answer 404 so tokens cannot be probed.
   */
  async viewByToken(token: string) {
    const q = await this.prisma.quote.findUnique({
      where: { publicToken: token },
      include: {
        lines: { orderBy: { position: 'asc' } },
        contact: { select: { name: true } },
        organization: { select: { name: true, logoUrl: true, brandPrimaryHex: true, brandAccentHex: true, invoiceFooter: true, defaultLocale: true } },
      },
    });
    if (!q || q.status === 'DRAFT') throw notFound('Quote');
    if (q.status === 'SENT') await this.prisma.quote.updateMany({ where: { id: q.id, status: 'SENT' }, data: { status: 'VIEWED', viewedAt: q.viewedAt ?? new Date() } });
    const expired = !!q.expiryDate && q.expiryDate < toDate(todayStr()) && q.status !== 'ACCEPTED' && q.status !== 'CONVERTED';
    const open = ['SENT', 'VIEWED'].includes(q.status) && !expired;
    return {
      quote: {
        number: q.number,
        status: expired && ['SENT', 'VIEWED'].includes(q.status) ? 'EXPIRED' : q.status === 'SENT' ? 'VIEWED' : q.status,
        issueDate: q.issueDate, expiryDate: q.expiryDate, currencyCode: q.currencyCode, reference: q.reference, notes: q.notes, terms: q.terms,
        subtotal: q.subtotal, discountTotal: q.discountTotal, taxTotal: q.taxTotal, total: q.total,
        lines: q.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxPercent: l.taxPercent, lineTotal: l.lineTotal })),
        customer: { name: q.contact.name },
      },
      organization: { name: q.organization.name, logoUrl: q.organization.logoUrl, brandPrimaryHex: q.organization.brandPrimaryHex, brandAccentHex: q.organization.brandAccentHex, footer: q.organization.invoiceFooter, locale: q.organization.defaultLocale },
      open,
    };
  }

  /** Public decline by token. Idempotent; an accepted, converted or draft quote cannot be declined. */
  async declineByToken(token: string) {
    const q = await this.prisma.quote.findUnique({ where: { publicToken: token } });
    if (!q || q.status === 'DRAFT') throw notFound('Quote');
    if (q.status === 'DECLINED') return { number: q.number, status: 'DECLINED' };
    if (!['SENT', 'VIEWED'].includes(q.status)) throw conflict('QUOTE_NOT_OPEN', `Only an open quote can be declined; this one is ${q.status.toLowerCase()}`);
    // Conditional claim: an acceptance / conversion that lands between the read above and this write must win.
    const claimed = await this.prisma.quote.updateMany({ where: { id: q.id, status: { in: ['SENT', 'VIEWED'] } }, data: { status: 'DECLINED', declinedAt: new Date() } });
    if (claimed.count !== 1) {
      const now = await this.prisma.quote.findUnique({ where: { id: q.id }, select: { status: true } });
      if (now?.status !== 'DECLINED') throw conflict('QUOTE_NOT_OPEN', 'The quote status changed; reload the page');
    }
    return { number: q.number, status: 'DECLINED' };
  }

  /** Public acceptance by unguessable token (no login). */
  async acceptByToken(token: string) {
    const q = await this.prisma.quote.findUnique({ where: { publicToken: token } });
    if (!q) throw notFound('Quote');
    if (q.expiryDate && q.expiryDate < toDate(todayStr()) && q.status !== 'ACCEPTED') throw conflict('QUOTE_EXPIRED', 'This quote has expired');
    if (!['SENT', 'VIEWED', 'ACCEPTED'].includes(q.status)) throw conflict('QUOTE_FINAL', 'This quote can no longer be accepted');
    if (q.status !== 'ACCEPTED') {
      // Conditional claim: a staff decline / expiry / conversion that lands between the read above and this write must win.
      const claimed = await this.prisma.quote.updateMany({ where: { id: q.id, status: { in: ['SENT', 'VIEWED'] } }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      if (claimed.count !== 1) {
        const now = await this.prisma.quote.findUnique({ where: { id: q.id }, select: { status: true } });
        if (now?.status !== 'ACCEPTED') throw conflict('QUOTE_FINAL', 'This quote can no longer be accepted');
      } else await this.webhooks.emit(q.organizationId, 'quote.accepted', { quoteId: q.id, number: q.number }, `quote.accepted:${q.id}`);
    }
    return { number: q.number, status: 'ACCEPTED' };
  }

  /** Staff records the customer's answer (phone, e-mail, in person). The public link does the same by token. */
  async respond(ctx: AuthContext, id: string, outcome: 'ACCEPTED' | 'DECLINED') {
    const db = this.prisma.tenant(ctx.orgId);
    const q = await db.quote.findUnique({ where: { id }, select: { id: true, number: true, status: true } });
    if (!q) throw notFound('Quote');
    if (!['SENT', 'VIEWED'].includes(q.status)) throw conflict('QUOTE_NOT_OPEN', `Only a sent quote can be ${outcome.toLowerCase()}; this one is ${q.status.toLowerCase()}`);
    const claimed = await db.quote.updateMany({ where: { id, status: { in: ['SENT', 'VIEWED'] } }, data: outcome === 'ACCEPTED' ? { status: 'ACCEPTED', acceptedAt: new Date() } : { status: 'DECLINED', declinedAt: new Date() } as never });
    if (claimed.count !== 1) throw conflict('QUOTE_NOT_OPEN', 'The quote status changed; reload and try again');
    if (outcome === 'ACCEPTED') await this.webhooks.emit(ctx.orgId, 'quote.accepted', { quoteId: id, number: q.number }, `quote.accepted:${id}`);
    return this.get(ctx, id);
  }

  /** 1-click conversion: creates a DRAFT invoice from the quote lines and marks the quote CONVERTED. */
  async convert(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const q = await db.quote.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!q) throw notFound('Quote');
    if (q.convertedInvoiceId) throw conflict('ALREADY_CONVERTED', 'This quote was already converted');
    if (!['SENT', 'VIEWED', 'ACCEPTED', 'DRAFT'].includes(q.status)) throw conflict('QUOTE_FINAL', `A ${q.status.toLowerCase()} quote cannot be converted`);
    const invoice = await this.invoices.create(ctx, {
      contactId: q.contactId, currencyCode: q.currencyCode, reference: q.number, notes: q.notes ?? undefined, terms: q.terms ?? undefined, shippingAmount: '0', issue: false,
      lines: q.lines.map((l) => ({ productId: l.productId ?? undefined, description: l.description, quantity: l.quantity.toString(), unit: l.unit ?? undefined, unitPrice: l.unitPrice.toString(), discountPercent: l.discountPercent.toString(), taxRateId: l.taxRateId ?? undefined })),
    }, { source: 'QUOTE' });
    // The claim re-checks the status: a decline (or a second convert) that landed since the read above must win.
    const claimed = await db.quote.updateMany({ where: { id, convertedInvoiceId: null, status: { in: ['SENT', 'VIEWED', 'ACCEPTED', 'DRAFT'] } }, data: { status: 'CONVERTED', convertedInvoiceId: invoice.id } });
    if (claimed.count !== 1) {
      await this.invoices.void(ctx, invoice.id, 'Quote conversion cancelled').catch(() => undefined); // do not leave an orphan draft behind
      const now = await db.quote.findUnique({ where: { id }, select: { convertedInvoiceId: true } });
      throw now?.convertedInvoiceId ? conflict('ALREADY_CONVERTED', 'This quote was already converted') : conflict('QUOTE_FINAL', 'The quote status changed; reload and try again');
    }
    return { quoteId: id, invoice };
  }
}

@Injectable()
export class CreditNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
  ) {}

  async create(ctx: AuthContext, dto: z.infer<typeof creditNoteBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const contact = await db.contact.findFirst({ where: { id: dto.contactId, deletedAt: null } });
    if (!contact) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
    if (dto.invoiceId && !(await db.invoice.findUnique({ where: { id: dto.invoiceId }, select: { id: true } }))) throw badRequest('INVOICE_NOT_FOUND', 'Invoice not found');
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    const lines = await this.invoices.prepareLines(db, dto.lines);
    const t = computeTotals(lines);
    return db.creditNote.create({
      data: { number: `DRAFT-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, contactId: contact.id, invoiceId: dto.invoiceId, status: 'DRAFT', issueDate: toDate(todayStr()), currencyCode: org.baseCurrencyCode, reason: dto.reason, subtotal: t.subtotal.minus(t.discountTotal), taxTotal: t.taxTotal, total: t.total, balance: t.total, createdById: ctx.userId,
        lines: { create: lines.map((l, i) => ({ position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice.times(D(1).minus(l.discountPercent.dividedBy(100))), taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.net, lineTax: l.lineTax, lineTotal: l.lineTotal })) } } as never,
      include: { lines: true },
    });
  }

  async issue(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    return db.$transaction(async (tx) => {
      const cn = await tx.creditNote.findUnique({ where: { id }, include: { lines: true } });
      if (!cn) throw notFound('Credit note');
      if (cn.status !== 'DRAFT') throw conflict('CREDIT_NOTE_NOT_DRAFT', 'Credit note was already issued');
      const claim = await tx.creditNote.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'ISSUED' } });
      if (claim.count !== 1) throw conflict('CREDIT_NOTE_NOT_DRAFT', 'Credit note was already issued');
      const number = await this.numbering.next(tx as never, ctx.orgId, 'CREDIT_NOTE');
      const productIds = cn.lines.map((l) => l.productId).filter((x): x is string => !!x);
      const products = productIds.length ? await tx.product.findMany({ where: { id: { in: productIds } } }) : [];
      const revenue = new Map<string, Dec>();
      for (const l of cn.lines) {
        const acct = products.find((p) => p.id === l.productId)?.incomeAccountId ?? 'SALES_REVENUE';
        revenue.set(acct, (revenue.get(acct) ?? ZERO).plus(l.lineSubtotal));
      }
      const lines: PostLine[] = [{ account: 'ACCOUNTS_RECEIVABLE', credit: cn.total, contactId: cn.contactId, description: `Credit note ${number}` }];
      for (const [account, amount] of revenue) lines.push({ account, debit: amount, description: `Credit note ${number}` });
      if (!D(cn.taxTotal).isZero()) lines.push({ account: 'TAX_PAYABLE', debit: cn.taxTotal, description: `Tax ${number}` });
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: toDate(todayStr()), memo: `Credit note ${number}`, sourceType: 'CREDIT_NOTE', sourceId: id, postingKey: `CREDIT_NOTE:${id}:POST`, createdById: ctx.userId, lines });
      return tx.creditNote.update({ where: { id }, data: { number, journalEntryId: entry.id } });
    });
  }

  /** Apply credit to an invoice: reduces its balance without any new journal entry (AR was already credited on issue). */
  async apply(ctx: AuthContext, id: string, dto: z.infer<typeof applyCreditBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const amount = D(dto.amount);
    return db.$transaction(async (tx) => {
      // Row-lock the credit note before reading its balance: two concurrent applies (same or different invoices)
      // would otherwise both see the full balance and credit it twice.
      const rows = await tx.$queryRaw<{ id: string; status: string; balance: Dec; amountApplied: Dec; contactId: string }[]>`SELECT "id","status"::text AS status,"balance","amountApplied","contactId" FROM "CreditNote" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
      const cn = rows[0];
      if (!cn || !['ISSUED', 'PARTIALLY_APPLIED'].includes(cn.status)) throw conflict('CREDIT_NOTE_NOT_APPLICABLE', 'Credit note is not available to apply');
      const inv = await this.invoices.lock(tx, ctx.orgId, dto.invoiceId);
      if (inv.contactId !== cn.contactId) throw badRequest('CONTACT_MISMATCH', 'Credit note and invoice belong to different customers');
      if (!['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'].includes(inv.status)) throw conflict('INVOICE_NOT_PAYABLE', 'Invoice cannot receive credit');
      if (amount.greaterThan(cn.balance)) throw unprocessable('CREDIT_EXCEEDS_BALANCE', 'Amount exceeds the credit note balance');
      if (amount.greaterThan(inv.balanceDue)) throw unprocessable('CREDIT_EXCEEDS_INVOICE', 'Amount exceeds the invoice balance');
      await tx.creditNoteAllocation.create({ data: { creditNoteId: id, invoiceId: dto.invoiceId, amount, appliedById: ctx.userId } as never });
      const balance = D(cn.balance).minus(amount);
      await tx.creditNote.update({ where: { id }, data: { amountApplied: D(cn.amountApplied).plus(amount), balance, status: balance.isZero() ? 'APPLIED' : 'PARTIALLY_APPLIED' } });
      const newBalance = D(inv.balanceDue).minus(amount);
      await tx.invoice.update({ where: { id: dto.invoiceId }, data: { amountCredited: D(inv.amountCredited).plus(amount), balanceDue: newBalance, status: newBalance.isZero() ? 'PAID' : inv.status as never, paidAt: newBalance.isZero() ? new Date() : undefined } });
      return { creditNoteId: id, invoiceId: dto.invoiceId, applied: amount.toFixed(4), creditBalance: balance.toFixed(4), invoiceBalance: newBalance.toFixed(4) };
    });
  }

  async list(ctx: AuthContext, q: PageQuery & { status?: string; contactId?: string; invoiceId?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.CreditNoteWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
      ...(ctx.contactIds ? { contactId: { in: [...ctx.contactIds] }, status: q.status && q.status !== 'DRAFT' ? (q.status as never) : { not: 'DRAFT' as never } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reason: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([db.creditNote.findMany({ where, orderBy: { createdAt: 'desc' }, include: { contact: { select: { id: true, name: true } } }, ...skipTake(q) }), db.creditNote.count({ where })]);
    return paged(items, total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cn = await db.creditNote.findUnique({
      where: { id },
      include: { lines: { orderBy: { position: 'asc' } }, contact: { select: { id: true, name: true, email: true } }, allocations: { include: { invoice: { select: { id: true, number: true } } }, orderBy: { appliedAt: 'desc' } } },
    });
    if (!cn || (ctx.contactIds && (!ctx.contactIds.includes(cn.contactId) || cn.status === 'DRAFT'))) throw notFound('Credit note');
    const invoice = cn.invoiceId ? await db.invoice.findUnique({ where: { id: cn.invoiceId }, select: { id: true, number: true } }) : null;
    const refunds = await db.payment.findMany({ where: { direction: 'OUTBOUND', reference: { startsWith: `CN:${cn.id}` } }, select: { id: true, number: true, amount: true, method: true, paymentDate: true, reference: true }, orderBy: { createdAt: 'desc' } });
    return { ...cn, invoice, refunds };
  }

  /**
   * Pays out the unapplied balance of an issued credit note (the customer's credit): the credit note already
   * credited AR, so the refund posts Dr AR / Cr bank and shrinks the credit-note balance. Row-locked and bounded
   * by the balance, so concurrent refunds can never pay out more than the credit.
   */
  async refund(ctx: AuthContext, id: string, dto: z.infer<typeof creditRefundBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const amount = D(dto.amount);
    return db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: string; balance: Dec; contactId: string; number: string }[]>`SELECT "id","status"::text AS status,"balance","contactId","number" FROM "CreditNote" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
      const cn = rows[0];
      if (!cn) throw notFound('Credit note');
      if (!['ISSUED', 'PARTIALLY_APPLIED'].includes(cn.status)) throw conflict('CREDIT_NOTE_NOT_REFUNDABLE', 'Only an issued credit note with a remaining balance can be refunded');
      if (amount.greaterThan(cn.balance)) throw unprocessable('REFUND_EXCEEDS_CREDIT', `Refund ${amount.toFixed(4)} exceeds the credit balance ${D(cn.balance).toFixed(4)}`, { balance: D(cn.balance).toFixed(4) });
      const bank = await tx.bankAccount.findFirst({ where: { id: dto.bankAccountId } });
      if (!bank || !bank.isActive) throw badRequest('NO_BANK_ACCOUNT', 'Choose an active bank or cash account to pay the refund from');
      const number = await this.numbering.next(tx as never, ctx.orgId, 'PAYMENT');
      const date = toDate(todayStr());
      const payment = await tx.payment.create({ data: { number, direction: 'OUTBOUND', contactId: cn.contactId, bankAccountId: bank.id, method: dto.method, status: 'COMPLETED', paymentDate: date, amount, currencyCode: bank.currencyCode, reference: `CN:${id}${dto.reference ? ` ${dto.reference}` : ''}`, createdById: ctx.userId } as never });
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date, memo: `Refund ${number} of credit note ${cn.number}`, sourceType: 'PAYMENT', sourceId: payment.id, postingKey: `REFUND:${payment.id}:POST`, createdById: ctx.userId,
        lines: [{ account: 'ACCOUNTS_RECEIVABLE', debit: amount, contactId: cn.contactId, description: `Refund ${number}` }, { account: bank.accountId, credit: amount, description: `Refund ${number}` }] });
      await tx.payment.update({ where: { id: payment.id }, data: { journalEntryId: entry.id } });
      const balance = D(cn.balance).minus(amount);
      const updated = await tx.creditNote.update({ where: { id }, data: { amountApplied: { increment: amount }, balance, status: balance.isZero() ? 'APPLIED' : 'PARTIALLY_APPLIED' } });
      return { creditNoteId: id, paymentId: payment.id, paymentNumber: number, refunded: amount.toFixed(4), creditBalance: balance.toFixed(4), status: updated.status };
    });
  }
}
