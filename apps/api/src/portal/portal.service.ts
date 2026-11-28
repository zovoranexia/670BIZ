import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { ReportsService } from '../accounting/reports.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D, ZERO } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { QuotesService } from '../invoicing/documents.service.js';
import { PdfService } from '../invoicing/pdf.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { portalInvoiceQuery, portalQuoteQuery, portalTicketBody, portalTicketQuery, profilePatch, statementQuery } from './portal.schemas.js';

const OPEN_INVOICE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as const;
const OPEN_QUOTE = ['SENT', 'VIEWED'] as const;
const money = (v: Prisma.Decimal.Value | null | undefined) => D(v ?? 0).toFixed(4);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Customer self-service. SECURITY MODEL: every query below is constrained to `ctx.contactIds` (the contacts linked to the
 * signed-in CLIENT user through PortalAccess) on top of the tenant client's organization filter. A record of another
 * contact or organization is indistinguishable from one that does not exist (404). Drafts and internal ticket notes are
 * never selected. Staff accounts (no contact scope) are refused outright.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    private readonly pdf: PdfService,
    private readonly quotes: QuotesService,
    private readonly numbering: NumberingService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  private scope(ctx: AuthContext): string[] {
    if (!ctx.contactIds || !ctx.userId) throw forbidden('CLIENT_ONLY', 'The customer portal is only available to customer accounts');
    return [...ctx.contactIds];
  }

  // ------------------------------------------------------------------ profile

  async me(ctx: AuthContext) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const [user, contacts, org] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId! }, select: { id: true, name: true, email: true, locale: true } }),
      db.contact.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true, email: true, phone: true, code: true }, orderBy: { name: 'asc' } }),
      this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, slug: true, logoUrl: true, brandPrimaryHex: true, brandAccentHex: true, baseCurrencyCode: true, defaultLocale: true, email: true, phone: true } }),
    ]);
    return { user, contacts, organization: org, permissions: [...ctx.permissions].filter((p) => p.startsWith('portal:')).sort() };
  }

  async updateMe(ctx: AuthContext, b: z.infer<typeof profilePatch>) {
    this.scope(ctx);
    const data: Record<string, unknown> = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.locale !== undefined) data.locale = b.locale;
    if (Object.keys(data).length) await this.prisma.user.update({ where: { id: ctx.userId! }, data });
    return this.me(ctx);
  }

  // ------------------------------------------------------------------ dashboard

  async dashboard(ctx: AuthContext) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const today = toDate(todayStr());
    const mine = { contactId: { in: ids }, status: { in: [...OPEN_INVOICE] } };
    const [org, balances, overdue, openQuotes, openTickets, recent] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } }),
      db.invoice.groupBy({ by: ['currencyCode'], where: mine, _sum: { balanceDue: true }, _count: { _all: true } }),
      db.invoice.groupBy({ by: ['currencyCode'], where: { ...mine, dueDate: { lt: today } }, _sum: { balanceDue: true }, _count: { _all: true } }),
      db.quote.count({ where: { contactId: { in: ids }, status: { in: [...OPEN_QUOTE] }, OR: [{ expiryDate: null }, { expiryDate: { gte: today } }] } }),
      db.ticket.count({ where: { contactId: { in: ids }, status: { notIn: ['RESOLVED', 'CLOSED'] } } }),
      db.invoice.findMany({ where: { contactId: { in: ids }, status: { not: 'DRAFT' } }, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }], take: 5, select: INVOICE_LIST }),
    ]);
    return {
      currency: org.baseCurrencyCode,
      balances: balances.map((b) => ({ currencyCode: b.currencyCode, amount: money(b._sum.balanceDue), invoices: b._count._all })),
      overdue: overdue.map((b) => ({ currencyCode: b.currencyCode, amount: money(b._sum.balanceDue), invoices: b._count._all })),
      openInvoices: balances.reduce((n, b) => n + b._count._all, 0),
      overdueInvoices: overdue.reduce((n, b) => n + b._count._all, 0),
      openQuotes,
      openTickets,
      recentInvoices: recent.map(invoiceListView),
    };
  }

  // ------------------------------------------------------------------ invoices

  async listInvoices(ctx: AuthContext, q: z.infer<typeof portalInvoiceQuery>) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.InvoiceWhereInput = {
      contactId: { in: ids },
      // Drafts are internal work in progress and are never visible to customers, whatever filter is asked for.
      status: q.open === 'true' ? { in: [...OPEN_INVOICE] } : q.status ? q.status : { not: 'DRAFT' },
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.invoice.findMany({ where, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }], select: INVOICE_LIST, ...skipTake(q as PageQuery) }),
      db.invoice.count({ where }),
    ]);
    return paged(rows.map(invoiceListView), total, q as PageQuery);
  }

  private async ownInvoice(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const inv = await this.prisma.tenant(ctx.orgId).invoice.findFirst({
      where: { id, contactId: { in: ids }, status: { not: 'DRAFT' } },
      select: {
        ...INVOICE_LIST, subtotal: true, discountTotal: true, taxTotal: true, shippingAmount: true, amountCredited: true, notes: true, terms: true, sentAt: true, paidAt: true,
        contact: { select: { id: true, name: true } },
        lines: { orderBy: { position: 'asc' }, select: { position: true, description: true, quantity: true, unit: true, unitPrice: true, discountPercent: true, taxPercent: true, lineSubtotal: true, lineDiscount: true, lineTax: true, lineTotal: true } },
        allocations: { orderBy: { createdAt: 'asc' }, select: { amount: true, payment: { select: { number: true, method: true, paymentDate: true, status: true } } } },
        payLinks: { where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: 'desc' }, take: 1, select: { token: true } },
      },
    });
    if (!inv) throw notFound('Invoice');
    return inv;
  }

  async getInvoice(ctx: AuthContext, id: string) {
    const inv = await this.ownInvoice(ctx, id);
    const view = invoiceListView(inv);
    // The pay token is a bearer secret for THIS invoice only; it is handed to its owner when payment is allowed.
    const payToken = view.payable && ctx.permissions.has('portal:pay_invoices') ? (inv.payLinks[0]?.token ?? null) : null;
    return {
      ...view,
      contact: inv.contact,
      subtotal: money(inv.subtotal), discountTotal: money(inv.discountTotal), taxTotal: money(inv.taxTotal), shippingAmount: money(inv.shippingAmount), amountCredited: money(inv.amountCredited),
      notes: inv.notes, terms: inv.terms, sentAt: inv.sentAt, paidAt: inv.paidAt,
      lines: inv.lines.map((l) => ({ position: l.position, description: l.description, quantity: money(l.quantity), unit: l.unit, unitPrice: money(l.unitPrice), discountPercent: money(l.discountPercent), taxPercent: money(l.taxPercent), lineSubtotal: money(l.lineSubtotal), lineDiscount: money(l.lineDiscount), lineTax: money(l.lineTax), lineTotal: money(l.lineTotal) })),
      payments: inv.allocations.filter((a) => a.payment.status === 'COMPLETED').map((a) => ({ number: a.payment.number, method: a.payment.method, date: day(a.payment.paymentDate), amount: money(a.amount) })),
      payToken,
    };
  }

  async invoicePdf(ctx: AuthContext, id: string) {
    await this.ownInvoice(ctx, id);
    return this.pdf.invoicePdf(ctx.orgId, id);
  }

  // ------------------------------------------------------------------ quotes

  private quoteView(q: { id: string; number: string; status: string; issueDate: Date; expiryDate: Date | null; currencyCode: string; total: Prisma.Decimal; reference: string | null; sentAt: Date | null; acceptedAt: Date | null; declinedAt: Date | null }) {
    const expired = !!q.expiryDate && q.expiryDate < toDate(todayStr()) && (q.status === 'SENT' || q.status === 'VIEWED');
    return {
      id: q.id, number: q.number, status: expired ? 'EXPIRED' : q.status, issueDate: day(q.issueDate), expiryDate: day(q.expiryDate), currencyCode: q.currencyCode, total: money(q.total), reference: q.reference,
      sentAt: q.sentAt, acceptedAt: q.acceptedAt, declinedAt: q.declinedAt, canRespond: !expired && (q.status === 'SENT' || q.status === 'VIEWED'),
    };
  }

  async listQuotes(ctx: AuthContext, q: z.infer<typeof portalQuoteQuery>) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.QuoteWhereInput = {
      contactId: { in: ids },
      status: q.status ? q.status : { not: 'DRAFT' },
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.quote.findMany({ where, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }], select: QUOTE_LIST, ...skipTake(q as PageQuery) }),
      db.quote.count({ where }),
    ]);
    return paged(rows.map((r) => this.quoteView(r)), total, q as PageQuery);
  }

  private async ownQuote(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const quote = await this.prisma.tenant(ctx.orgId).quote.findFirst({
      where: { id, contactId: { in: ids }, status: { not: 'DRAFT' } },
      select: {
        ...QUOTE_LIST, subtotal: true, discountTotal: true, taxTotal: true, notes: true, terms: true, publicToken: true,
        lines: { orderBy: { position: 'asc' }, select: { position: true, description: true, quantity: true, unit: true, unitPrice: true, discountPercent: true, taxPercent: true, lineSubtotal: true, lineDiscount: true, lineTax: true, lineTotal: true } },
      },
    });
    if (!quote) throw notFound('Quote');
    return quote;
  }

  async getQuote(ctx: AuthContext, id: string) {
    let q = await this.ownQuote(ctx, id);
    if (q.status === 'SENT') {
      // First look by the customer: same effect as the public view link.
      await this.prisma.tenant(ctx.orgId).quote.updateMany({ where: { id, status: 'SENT' }, data: { status: 'VIEWED', viewedAt: new Date() } });
      q = await this.ownQuote(ctx, id);
    }
    const { publicToken: _t, lines, subtotal, discountTotal, taxTotal, notes, terms, ...head } = q;
    return {
      ...this.quoteView(head),
      subtotal: money(subtotal), discountTotal: money(discountTotal), taxTotal: money(taxTotal), notes, terms,
      lines: lines.map((l) => ({ position: l.position, description: l.description, quantity: money(l.quantity), unit: l.unit, unitPrice: money(l.unitPrice), discountPercent: money(l.discountPercent), taxPercent: money(l.taxPercent), lineSubtotal: money(l.lineSubtotal), lineDiscount: money(l.lineDiscount), lineTax: money(l.lineTax), lineTotal: money(l.lineTotal) })),
    };
  }

  async acceptQuote(ctx: AuthContext, id: string) {
    const q = await this.ownQuote(ctx, id);
    if (!q.publicToken) throw conflict('QUOTE_FINAL', 'This quote can no longer be accepted');
    await this.quotes.acceptByToken(q.publicToken); // shared rules: expiry, final states, idempotent re-accept, webhook
    return this.getQuote(ctx, id);
  }

  async declineQuote(ctx: AuthContext, id: string) {
    const q = await this.ownQuote(ctx, id);
    if (q.expiryDate && q.expiryDate < toDate(todayStr()) && q.status !== 'ACCEPTED') throw conflict('QUOTE_EXPIRED', 'This quote has expired');
    const claimed = await this.prisma.tenant(ctx.orgId).quote.updateMany({ where: { id, status: { in: [...OPEN_QUOTE] } }, data: { status: 'DECLINED', declinedAt: new Date() } });
    if (claimed.count !== 1) {
      if (q.status === 'DECLINED') return this.getQuote(ctx, id); // idempotent
      throw conflict('QUOTE_FINAL', 'This quote can no longer be declined');
    }
    return this.getQuote(ctx, id);
  }

  // ------------------------------------------------------------------ statement

  async statement(ctx: AuthContext, q: z.infer<typeof statementQuery>) {
    const ids = this.scope(ctx);
    const contactId = q.contactId ?? ids[0];
    if (!contactId || !ids.includes(contactId)) throw notFound('Contact');
    const to = q.to;
    const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) throw badRequest('INVALID_RANGE', 'The start date is after the end date');
    const contact = await this.prisma.tenant(ctx.orgId).contact.findFirst({ where: { id: contactId, deletedAt: null }, select: { id: true, name: true } });
    if (!contact) throw notFound('Contact');
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    // An organization without a chart of accounts has no ledger to report on yet.
    if (!(await this.prisma.tenant(ctx.orgId).account.count({ where: { systemKey: { in: ['ACCOUNTS_RECEIVABLE', 'ACCOUNTS_PAYABLE'] } } }))) {
      return { currency: org.baseCurrencyCode, contact, from, to, openingBalance: '0.0000', lines: [], closingBalance: '0.0000' };
    }
    // portal: receivable lines only and no staff-written journal memos (void reasons, internal notes) for the customer.
    const report = await this.reports.contactStatement(ctx.orgId, contactId, from, to, { portal: true });
    return { currency: org.baseCurrencyCode, contact: { id: report.contact.id, name: report.contact.name }, from, to, openingBalance: report.openingBalance, lines: report.lines, closingBalance: report.closingBalance };
  }

  // ------------------------------------------------------------------ tickets

  async listTickets(ctx: AuthContext, q: z.infer<typeof portalTicketQuery>) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.TicketWhereInput = {
      contactId: { in: ids },
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { subject: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.ticket.findMany({ where, orderBy: { lastActivityAt: 'desc' }, select: TICKET_LIST, ...skipTake(q as PageQuery) }),
      db.ticket.count({ where }),
    ]);
    return paged(items, total, q as PageQuery);
  }

  async getTicket(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const t = await this.prisma.tenant(ctx.orgId).ticket.findFirst({
      where: { id, contactId: { in: ids } },
      select: { ...TICKET_LIST, messages: { where: { isInternal: false }, orderBy: { createdAt: 'asc' }, select: { id: true, authorType: true, body: true, createdAt: true } } },
    });
    if (!t) throw notFound('Ticket');
    return t;
  }

  async createTicket(ctx: AuthContext, b: z.infer<typeof portalTicketBody>) {
    const ids = this.scope(ctx);
    const contactId = b.contactId ?? ids[0];
    if (!contactId || !ids.includes(contactId)) {
      if (!ids.length) throw forbidden('NO_CUSTOMER_PROFILE', 'This account is not linked to a customer profile');
      throw notFound('Contact');
    }
    const db = this.prisma.tenant(ctx.orgId);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId! }, select: { name: true, email: true } });
    const ticket = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'TICKET');
      return tx.ticket.create({
        data: {
          number, subject: b.subject, status: 'OPEN', priority: b.priority ?? 'MEDIUM', source: 'PORTAL', contactId, requesterName: user.name, requesterEmail: user.email,
          messages: { create: { authorType: 'CONTACT', authorContactId: contactId, isInternal: false, body: b.message, channel: 'PORTAL' } },
        } as never,
        select: TICKET_LIST,
      });
    });
    await this.webhooks.emit(ctx.orgId, 'ticket.created', { ticketId: ticket.id, number: ticket.number, contactId }, `ticket.created:${ticket.id}`).catch(() => 0);
    return ticket;
  }

  async replyTicket(ctx: AuthContext, id: string, message: string) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const t = await db.ticket.findFirst({ where: { id, contactId: { in: ids } }, select: { id: true, status: true, contactId: true } });
    if (!t) throw notFound('Ticket');
    if (t.status === 'CLOSED') throw conflict('TICKET_CLOSED', 'This ticket is closed. Please open a new ticket.');
    await db.ticket.update({
      where: { id },
      data: {
        lastActivityAt: new Date(),
        // A customer answer re-opens a resolved ticket and returns a waiting one to the agents.
        ...(t.status === 'RESOLVED' || t.status === 'PENDING' ? { status: 'OPEN', resolvedAt: null } : {}),
        messages: { create: { authorType: 'CONTACT', authorContactId: t.contactId, isInternal: false, body: message, channel: 'PORTAL' } },
      } as never,
    });
    return this.getTicket(ctx, id);
  }
}

const INVOICE_LIST = { id: true, number: true, status: true, issueDate: true, dueDate: true, currencyCode: true, total: true, amountPaid: true, balanceDue: true, reference: true } as const;
const QUOTE_LIST = { id: true, number: true, status: true, issueDate: true, expiryDate: true, currencyCode: true, total: true, reference: true, sentAt: true, acceptedAt: true, declinedAt: true } as const;
const TICKET_LIST = { id: true, number: true, subject: true, status: true, priority: true, contactId: true, createdAt: true, lastActivityAt: true } as const;

function invoiceListView(i: { id: string; number: string; status: string; issueDate: Date; dueDate: Date; currencyCode: string; total: Prisma.Decimal; amountPaid: Prisma.Decimal; balanceDue: Prisma.Decimal; reference: string | null }) {
  const open = (OPEN_INVOICE as readonly string[]).includes(i.status);
  const overdue = open && i.dueDate < toDate(todayStr());
  return {
    id: i.id, number: i.number, status: i.status, issueDate: day(i.issueDate), dueDate: day(i.dueDate), currencyCode: i.currencyCode, total: money(i.total), amountPaid: money(i.amountPaid), balanceDue: money(i.balanceDue), reference: i.reference,
    overdue, payable: open && D(i.balanceDue).greaterThan(ZERO),
  };
}
