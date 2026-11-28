import { Injectable } from '@nestjs/common';
import type { PaymentMethod, Prisma } from '@prisma/client';
import { asLedgerTx, LedgerService } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { DomainEvents } from '../events/domain-events.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import { InvoicesService } from './invoices.service.js';

export interface ApplyPaymentInput {
  organizationId: string;
  invoiceId: string;
  amount: Prisma.Decimal.Value;
  method: PaymentMethod;
  /** Ledger destination. Falls back to the gateway's bank account, then the org default. */
  bankAccountId?: string;
  gatewayConfigId?: string;
  payLinkId?: string;
  date?: string;
  reference?: string;
  /** Replays with the same key return the original payment instead of paying twice. */
  idempotencyKey?: string;
  createdById?: string;
  /** Point-of-sale session the money was taken in (drawer reconciliation). */
  posSessionId?: string;
  notes?: string;
}

/** What `applyInTx` returns: enough for the caller to run `afterCommit` once its transaction has committed. */
export interface AppliedPayment extends ApplyPaymentResult {
  contactId: string | null;
  paidFully: boolean;
}

export interface ApplyPaymentResult {
  paymentId: string;
  number: string;
  created: boolean;
  fullyPaid: boolean;
  balanceDue: string;
}

const PAYABLE = new Set(['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE']);

/**
 * The single place where money is applied to an invoice. Manual receipts, public
 * pay-link payments and gateway webhooks ALL go through `apply`, so they share the
 * same guarantees: row-locked invoice, no overpayment, balanced ledger posting and
 * idempotency by key.
 */
@Injectable()
export class InvoicePaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly invoices: InvoicesService,
    private readonly events: DomainEvents,
    private readonly webhooks: WebhookDispatcher,
    private readonly mail: MailService,
  ) {}

  async apply(input: ApplyPaymentInput): Promise<ApplyPaymentResult> {
    const orgId = input.organizationId;
    const db = this.prisma.tenant(orgId);
    const amount = D(input.amount);
    if (!amount.isPositive()) throw badRequest('INVALID_AMOUNT', 'Payment amount must be greater than zero');
    const outcome = await db.$transaction((tx) => this.applyInTx(tx, input));
    if (outcome.created) await this.afterCommit(orgId, input.invoiceId, outcome.paymentId, outcome.paidFully, amount);
    return { paymentId: outcome.paymentId, number: outcome.number, created: outcome.created, fullyPaid: outcome.fullyPaid, balanceDue: outcome.balanceDue };
  }

  /**
   * Same guarantees as `apply`, but inside a transaction the caller already owns (point of sale creates the
   * invoice, moves stock and takes the money atomically). The caller MUST call `afterCommit` for every
   * result with `created: true` once its transaction has committed.
   */
  async applyInTx(tx: TenantTx, input: ApplyPaymentInput): Promise<AppliedPayment> {
    const orgId = input.organizationId;
    const amount = D(input.amount);
    if (!amount.isPositive()) throw badRequest('INVALID_AMOUNT', 'Payment amount must be greater than zero');
    // Lock first, THEN check the idempotency key: a concurrent duplicate waits here and then sees the
    // payment the winner created, instead of failing on the (now paid) invoice.
    const inv = await this.invoices.lock(tx, orgId, input.invoiceId);
    if (input.idempotencyKey) {
      const existing = await tx.payment.findFirst({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return { paymentId: existing.id, number: existing.number, created: false, fullyPaid: D(inv.balanceDue).isZero(), balanceDue: D(inv.balanceDue).toFixed(4), contactId: existing.contactId, paidFully: false };
    }
    if (!PAYABLE.has(inv.status)) throw conflict('INVOICE_NOT_PAYABLE', `A ${inv.status.toLowerCase()} invoice cannot receive payments`);
    if (amount.greaterThan(inv.balanceDue)) throw unprocessable('OVERPAYMENT', `Payment ${amount.toFixed(4)} exceeds the balance due ${D(inv.balanceDue).toFixed(4)}`, { balanceDue: D(inv.balanceDue).toFixed(4) });

    const bank = await this.resolveBankAccount(tx, input);
    const number = await this.numbering.next(tx as never, orgId, 'PAYMENT');
    const date = toDate(input.date ?? todayStr());
    const payment = await tx.payment.create({
      data: { number, direction: 'INBOUND', contactId: inv.contactId, bankAccountId: bank.id, method: input.method, gatewayConfigId: input.gatewayConfigId, payLinkId: input.payLinkId, status: 'COMPLETED', paymentDate: date, amount, currencyCode: (await tx.invoice.findUniqueOrThrow({ where: { id: input.invoiceId }, select: { currencyCode: true } })).currencyCode, reference: input.reference, notes: input.notes, posSessionId: input.posSessionId, idempotencyKey: input.idempotencyKey, createdById: input.createdById, allocations: { create: { organizationId: orgId, invoiceId: input.invoiceId, amount } } } as never,
    });
    const entry = await this.ledger.post(asLedgerTx(tx), {
      organizationId: orgId, date, memo: `Payment ${number} for ${inv.number}`, sourceType: 'PAYMENT', sourceId: payment.id, postingKey: `PAYMENT:${payment.id}:POST`, createdById: input.createdById,
      lines: [{ account: bank.accountId, debit: amount, description: `Payment ${number}` }, { account: 'ACCOUNTS_RECEIVABLE', credit: amount, contactId: inv.contactId, description: `Payment ${number}` }],
    });
    await tx.payment.update({ where: { id: payment.id }, data: { journalEntryId: entry.id } });

    const paid = D(inv.amountPaid).plus(amount);
    const balance = D(inv.total).minus(paid).minus(inv.amountCredited);
    await tx.invoice.update({ where: { id: input.invoiceId }, data: { amountPaid: paid, balanceDue: balance, status: balance.isZero() ? 'PAID' : 'PARTIALLY_PAID', paidAt: balance.isZero() ? new Date() : null } });
    return { paymentId: payment.id, number, created: true, fullyPaid: balance.isZero(), balanceDue: balance.toFixed(4), contactId: inv.contactId, paidFully: balance.isZero() };
  }

  private async resolveBankAccount(tx: TenantTx, input: ApplyPaymentInput) {
    let id = input.bankAccountId;
    if (!id && input.gatewayConfigId) id = (await tx.paymentGatewayConfig.findUnique({ where: { id: input.gatewayConfigId }, select: { bankAccountId: true } }))?.bankAccountId ?? undefined;
    const bank = id ? await tx.bankAccount.findUnique({ where: { id } }) : await tx.bankAccount.findFirst({ where: { isDefault: true, isActive: true } });
    if (!bank) throw badRequest('NO_BANK_ACCOUNT', 'No bank account is available to receive this payment');
    if (!bank.isActive) throw badRequest('BANK_ACCOUNT_INACTIVE', 'Bank account is inactive');
    return bank;
  }

  /** Events, webhooks and the receipt e-mail. Run once per created payment, AFTER its transaction committed. */
  async afterCommit(orgId: string, invoiceId: string, paymentId: string, fullyPaid: boolean, amount: Dec) {
    await this.events.emit('payment.recorded', { organizationId: orgId, paymentId, invoiceId });
    await this.webhooks.emit(orgId, 'payment.recorded', { paymentId, invoiceId, amount: amount.toFixed(4) }, `payment.recorded:${paymentId}`);
    if (fullyPaid) {
      await this.events.emit('invoice.paid', { organizationId: orgId, invoiceId, paymentId });
      await this.webhooks.emit(orgId, 'invoice.paid', { invoiceId, paymentId }, `invoice.paid:${invoiceId}`);
    }
    const db = this.prisma.tenant(orgId);
    const inv = await db.invoice.findUnique({ where: { id: invoiceId }, select: { number: true, contact: { select: { name: true, email: true, preferredLocale: true } } } });
    if (inv?.contact.email) {
      const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { name: true, defaultLocale: true } });
      await this.mail.enqueue({ organizationId: orgId, to: inv.contact.email, templateKey: 'invoice.receipt', locale: inv.contact.preferredLocale ?? org.defaultLocale, entityType: 'Payment', entityId: paymentId, vars: { contact: { name: inv.contact.name }, org: { name: org.name }, invoice: { number: inv.number }, payment: { amount: amount.toFixed(2) } } });
    }
  }

  // ------------------------------------------------------------------ staff-facing

  record(ctx: AuthContext, invoiceId: string, dto: { amount: string; method: PaymentMethod; bankAccountId: string; date?: string; reference?: string; idempotencyKey?: string }) {
    return this.apply({ organizationId: ctx.orgId, invoiceId, amount: dto.amount, method: dto.method, bankAccountId: dto.bankAccountId, date: dto.date, reference: dto.reference, idempotencyKey: dto.idempotencyKey, createdById: ctx.userId });
  }

  async list(ctx: AuthContext, q: PageQuery & { direction?: string; method?: string; status?: string; contactId?: string; invoiceId?: string; from?: string; to?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PaymentWhereInput = {
      ...(q.direction ? { direction: q.direction as never } : {}),
      ...(q.method ? { method: q.method as never } : {}),
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.invoiceId ? { allocations: { some: { invoiceId: q.invoiceId } } } : {}),
      ...(q.from || q.to ? { paymentDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(ctx.contactIds ? { contactId: { in: [...ctx.contactIds] } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total, totals] = await Promise.all([
      db.payment.findMany({ where, orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }], include: { allocations: { include: { invoice: { select: { id: true, number: true } } } }, contact: { select: { id: true, name: true } }, bankAccount: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.payment.count({ where }),
      db.payment.groupBy({ by: ['direction'], where: { ...where, status: { in: ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amount: true, unallocatedAmount: true } }),
    ]);
    const sumOf = (d: string, k: 'amount' | 'unallocatedAmount') => D(totals.find((t) => t.direction === d)?._sum[k] ?? 0).toFixed(4);
    return { ...paged(items, total, q), totals: { received: sumOf('INBOUND', 'amount'), refunded: sumOf('OUTBOUND', 'amount'), unallocated: sumOf('INBOUND', 'unallocatedAmount') } };
  }

  /** Manual refund: posts the opposite entry (Dr AR / Cr bank) and re-opens the invoice balance. */
  async refund(ctx: AuthContext, paymentId: string, dto: { amount: string; bankAccountId?: string; reason?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const amount = D(dto.amount);
    const result = await db.$transaction(async (tx) => {
      const p = await tx.payment.findUnique({ where: { id: paymentId }, include: { allocations: true } });
      if (!p || p.direction !== 'INBOUND') throw notFound('Payment');
      const alloc = p.allocations.find((a) => a.invoiceId);
      if (!alloc?.invoiceId) throw badRequest('NOT_AN_INVOICE_PAYMENT', 'Only invoice payments can be refunded here');
      // Lock the invoice FIRST, then read what was already refunded: concurrent refunds of one payment serialize here
      // and each sees the previous one (reading before the lock let two requests both pass the "not more than paid" check).
      const inv = await this.invoices.lock(tx, ctx.orgId, alloc.invoiceId);
      const refunded = (await tx.payment.findMany({ where: { refundOfPaymentId: p.id }, select: { amount: true } })).reduce<Dec>((s, r) => s.plus(r.amount), ZERO);
      if (amount.plus(refunded).greaterThan(p.amount)) throw unprocessable('REFUND_EXCEEDS_PAYMENT', 'Refund exceeds the amount paid');
      const bank = await tx.bankAccount.findFirstOrThrow({ where: { id: dto.bankAccountId ?? p.bankAccountId ?? '' } });
      const number = await this.numbering.next(tx as never, ctx.orgId, 'PAYMENT');
      const refund = await tx.payment.create({ data: { number, direction: 'OUTBOUND', contactId: p.contactId, bankAccountId: bank.id, method: p.method, status: 'COMPLETED', paymentDate: toDate(todayStr()), amount, currencyCode: p.currencyCode, reference: dto.reason, refundOfPaymentId: p.id, createdById: ctx.userId } as never });
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: toDate(todayStr()), memo: `Refund ${number} of ${p.number}`, sourceType: 'PAYMENT', sourceId: refund.id, postingKey: `REFUND:${refund.id}:POST`, createdById: ctx.userId,
        lines: [{ account: 'ACCOUNTS_RECEIVABLE', debit: amount, contactId: p.contactId ?? undefined, description: `Refund ${number}` }, { account: bank.accountId, credit: amount, description: `Refund ${number}` }] });
      await tx.payment.update({ where: { id: refund.id }, data: { journalEntryId: entry.id } });
      const totalRefunded = refunded.plus(amount);
      await tx.payment.update({ where: { id: p.id }, data: { status: totalRefunded.equals(p.amount) ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
      const paid = D(inv.amountPaid).minus(amount);
      const balance = D(inv.total).minus(paid).minus(inv.amountCredited);
      await tx.invoice.update({ where: { id: alloc.invoiceId }, data: { amountPaid: paid, balanceDue: balance, status: paid.isZero() ? 'SENT' : 'PARTIALLY_PAID', paidAt: null } });
      return { id: refund.id, number, amount: amount.toFixed(4), invoiceId: alloc.invoiceId };
    });
    await this.webhooks.emit(ctx.orgId, 'payment.recorded', { paymentId: result.id, refund: true, invoiceId: result.invoiceId }, `payment.refund:${result.id}`);
    return result;
  }
}
