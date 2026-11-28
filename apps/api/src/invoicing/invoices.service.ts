import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { computeLine, computeTotals, D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { DomainEvents } from '../events/domain-events.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService, type TenantDb } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { InvoiceDto, LineDto } from './invoice.schemas.js';

const DAY = 86_400_000;
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

type Db = TenantDb | Parameters<Parameters<TenantDb['$transaction']>[0]>[0];

export interface PreparedLine {
  productId?: string;
  accountId?: string;
  description: string;
  quantity: Dec;
  unit?: string;
  unitPrice: Dec;
  discountPercent: Dec;
  taxRateId?: string;
  taxPercent: Dec;
  lineSubtotal: Dec;
  lineDiscount: Dec;
  lineTax: Dec;
  lineTotal: Dec;
  net: Dec;
}

@Injectable()
export class InvoicesService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly events: DomainEvents,
    private readonly webhooks: WebhookDispatcher,
    private readonly mail: MailService,
    private readonly crypto: CryptoService,
  ) {}

  // ------------------------------------------------------------------ line preparation

  /** Resolves product/tax defaults and computes every amount with exact decimals. */
  async prepareLines(db: Db, lines: Pick<LineDto, 'productId' | 'description' | 'quantity' | 'unit' | 'unitPrice' | 'discountPercent' | 'taxRateId' | 'accountId'>[]): Promise<PreparedLine[]> {
    const productIds = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
    const products = productIds.length ? await db.product.findMany({ where: { id: { in: productIds }, deletedAt: null } }) : [];
    if (products.length !== productIds.length) throw badRequest('PRODUCT_NOT_FOUND', 'One or more products do not exist');
    const pmap = new Map(products.map((p) => [p.id, p]));
    const taxIds = [...new Set(lines.map((l) => l.taxRateId ?? pmap.get(l.productId ?? '')?.taxRateId).filter((x): x is string => !!x))];
    const taxes = taxIds.length ? await db.taxRate.findMany({ where: { id: { in: taxIds }, isActive: true } }) : [];
    if (taxes.length !== taxIds.length) throw badRequest('TAX_RATE_NOT_FOUND', 'One or more tax rates do not exist or are inactive');
    const tmap = new Map(taxes.map((t) => [t.id, t]));

    return lines.map((l) => {
      const taxRateId = l.taxRateId ?? pmap.get(l.productId ?? '')?.taxRateId ?? undefined;
      const taxPercent = taxRateId ? D(tmap.get(taxRateId)!.ratePercent) : ZERO;
      const c = computeLine({ quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxPercent });
      return { productId: l.productId, accountId: l.accountId, description: l.description, quantity: D(l.quantity), unit: l.unit ?? pmap.get(l.productId ?? '')?.unit, unitPrice: D(l.unitPrice), discountPercent: D(l.discountPercent ?? 0), taxRateId, taxPercent, ...c };
    });
  }

  private lineRows(lines: PreparedLine[]) {
    return lines.map((l, i) => ({
      position: i + 1, productId: l.productId, accountId: l.accountId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice,
      discountPercent: l.discountPercent, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineDiscount: l.lineDiscount, lineTax: l.lineTax, lineTotal: l.lineTotal,
    }));
  }

  private async assertBaseCurrency(db: Db, orgId: string, currency: string) {
    const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { baseCurrencyCode: true } });
    if (currency !== org.baseCurrencyCode) {
      throw unprocessable('FX_NOT_ENABLED', `Documents are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
    }
  }

  // ------------------------------------------------------------------ create / update / read

  async create(ctx: AuthContext, dto: InvoiceDto, opts: { source?: 'MANUAL' | 'QUOTE' | 'RECURRING' | 'LICENSE_ORDER' | 'API'; salesOrderId?: string; recurringInvoiceId?: string } = {}) {
    const db = this.prisma.tenant(ctx.orgId);
    const contact = await db.contact.findFirst({ where: { id: dto.contactId, deletedAt: null } });
    if (!contact) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true, defaultPaymentTermsDays: true } });
    const currency = dto.currencyCode ?? contact.currencyCode ?? org.baseCurrencyCode;
    await this.assertBaseCurrency(db, ctx.orgId, currency);

    const issueDate = toDate(dto.issueDate ?? todayStr());
    const dueDate = dto.dueDate ? toDate(dto.dueDate) : addDays(issueDate, contact.paymentTermsDays ?? org.defaultPaymentTermsDays);
    if (dueDate < issueDate) throw badRequest('INVALID_DUE_DATE', 'Due date cannot be before the issue date');

    const lines = await this.prepareLines(db, dto.lines);
    const totals = computeTotals(lines, { shipping: dto.shippingAmount });
    const created = await db.invoice.create({
      data: {
        number: `DRAFT-${this.crypto.token(9)}`, contactId: contact.id, status: 'DRAFT', source: opts.source ?? 'MANUAL', issueDate, dueDate, currencyCode: currency,
        reference: dto.reference, notes: dto.notes, terms: dto.terms, shippingAmount: D(dto.shippingAmount ?? 0), ...totals, balanceDue: totals.total,
        salesOrderId: opts.salesOrderId, recurringInvoiceId: opts.recurringInvoiceId, createdById: ctx.userId,
        lines: { create: this.lineRows(lines) },
      } as never,
      select: { id: true },
    });
    return dto.issue ? this.send(ctx, created.id) : this.get(ctx, created.id);
  }

  async update(ctx: AuthContext, id: string, dto: Partial<Omit<InvoiceDto, 'issue' | 'contactId'>>) {
    const db = this.prisma.tenant(ctx.orgId);
    return db.$transaction(async (tx) => {
      const inv = await this.lock(tx, ctx.orgId, id);
      if (inv.status !== 'DRAFT') throw conflict('INVOICE_NOT_DRAFT', 'Only draft invoices can be edited; void and reissue instead');
      const data: Prisma.InvoiceUncheckedUpdateInput = {};
      if (dto.issueDate) data.issueDate = toDate(dto.issueDate);
      if (dto.dueDate) data.dueDate = toDate(dto.dueDate);
      if (dto.issueDate || dto.dueDate) {
        const cur = await tx.invoice.findUniqueOrThrow({ where: { id }, select: { issueDate: true, dueDate: true } });
        if (((data.dueDate as Date | undefined) ?? cur.dueDate) < ((data.issueDate as Date | undefined) ?? cur.issueDate)) throw badRequest('INVALID_DUE_DATE', 'Due date cannot be before the issue date');
      }
      if (dto.reference !== undefined) data.reference = dto.reference;
      if (dto.notes !== undefined) data.notes = dto.notes;
      if (dto.terms !== undefined) data.terms = dto.terms;
      if (dto.currencyCode) {
        await this.assertBaseCurrency(tx, ctx.orgId, dto.currencyCode);
        data.currencyCode = dto.currencyCode;
      }
      if (dto.lines || dto.shippingAmount !== undefined) {
        const existing = dto.lines ? null : await tx.invoiceLine.findMany({ where: { invoiceId: id } });
        const prepared = dto.lines
          ? await this.prepareLines(tx, dto.lines)
          : await this.prepareLines(tx, existing!.map((l) => ({ productId: l.productId ?? undefined, description: l.description, quantity: l.quantity.toString(), unit: l.unit ?? undefined, unitPrice: l.unitPrice.toString(), discountPercent: l.discountPercent.toString(), taxRateId: l.taxRateId ?? undefined, accountId: l.accountId ?? undefined })));
        const ship = dto.shippingAmount ?? (await tx.invoice.findUniqueOrThrow({ where: { id }, select: { shippingAmount: true } })).shippingAmount.toString();
        const totals = computeTotals(prepared, { shipping: ship });
        Object.assign(data, { ...totals, shippingAmount: D(ship), balanceDue: totals.total });
        if (dto.lines) {
          await this.releaseBilledTime(tx, id);
          await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
          await tx.invoiceLine.createMany({ data: this.lineRows(prepared).map((r) => ({ ...r, invoiceId: id })) as never });
        }
      }
      await tx.invoice.update({ where: { id }, data });
      return null;
    }).then(() => this.get(ctx, id));
  }

  /** Time entries billed onto this invoice's lines go back to APPROVED (billable again) when the lines are replaced or the invoice is voided. */
  private async releaseBilledTime(tx: Db, invoiceId: string) {
    const lines = await tx.invoiceLine.findMany({ where: { invoiceId }, select: { id: true } });
    if (!lines.length) return;
    await tx.timeEntry.updateMany({ where: { invoiceLineId: { in: lines.map((l) => l.id) }, status: 'BILLED' }, data: { status: 'APPROVED', invoiceLineId: null } });
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const inv = await db.invoice.findUnique({
      where: { id },
      include: {
        lines: { orderBy: { position: 'asc' } },
        contact: { select: { id: true, name: true, email: true, code: true } },
        payLinks: { where: { revokedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { token: true, viewCount: true, lastViewedAt: true } },
        allocations: { include: { payment: { select: { id: true, number: true, method: true, paymentDate: true, status: true } } } },
        creditAllocations: { include: { creditNote: { select: { id: true, number: true } } }, orderBy: { appliedAt: 'desc' } },
      },
    });
    if (!inv) throw notFound('Invoice');
    const { payLinks, ...rest } = inv;
    const token = payLinks[0]?.token;
    return { ...rest, payUrl: token ? `${this.env.APP_URL}/pay/${token}` : null, payLink: payLinks[0] ?? null };
  }

  async list(ctx: AuthContext, q: PageQuery & { status?: string; contactId?: string; from?: string; to?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.InvoiceWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      // Customers only ever see issued documents: drafts are internal work in progress.
      ...(ctx.contactIds ? { contactId: { in: [...ctx.contactIds] }, status: q.status && q.status !== 'DRAFT' ? (q.status as never) : { not: 'DRAFT' as never } } : {}),
      ...(q.from || q.to ? { issueDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.invoice.findMany({ where, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }], include: { contact: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.invoice.count({ where }),
    ]);
    return paged(items, total, q);
  }

  /** Totals strip and tab counters for the invoice list (same customer/date filters as the list, status ignored). */
  async stats(ctx: AuthContext, q: { contactId?: string; from?: string; to?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const base: Prisma.InvoiceWhereInput = {
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(ctx.contactIds ? { contactId: { in: [...ctx.contactIds] }, status: { not: 'DRAFT' as never } } : {}),
      ...(q.from || q.to ? { issueDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
    };
    const open = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as never[];
    const [byStatus, overdue] = await Promise.all([
      db.invoice.groupBy({ by: ['status'], where: base, _count: { _all: true }, _sum: { total: true, balanceDue: true } }),
      db.invoice.aggregate({ where: { ...base, status: { in: open }, dueDate: { lt: toDate(todayStr()) }, balanceDue: { gt: 0 } }, _count: { _all: true }, _sum: { balanceDue: true } }),
    ]);
    const counts: Record<string, number> = {};
    let outstanding = ZERO;
    let paid = ZERO;
    let draft = ZERO;
    for (const r of byStatus) {
      counts[r.status] = r._count._all;
      if ((open as string[]).includes(r.status)) outstanding = outstanding.plus(r._sum.balanceDue ?? 0);
      if (r.status === 'PAID') paid = paid.plus(r._sum.total ?? 0);
      if (r.status === 'DRAFT') draft = draft.plus(r._sum.total ?? 0);
    }
    const all = Object.values(counts).reduce((a, b) => a + b, 0);
    return { counts: { ALL: all, ...counts }, outstanding: outstanding.toFixed(4), overdue: D(overdue._sum.balanceDue ?? 0).toFixed(4), overdueCount: overdue._count._all, paid: paid.toFixed(4), draft: draft.toFixed(4) };
  }

  /** Audit trail + pay-link views + reminders for one invoice, newest first. */
  async activity(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const inv = await db.invoice.findUnique({ where: { id }, select: { id: true, createdAt: true, sentAt: true, firstViewedAt: true, paidAt: true, voidedAt: true, voidReason: true, remindersSent: true, lastReminderAt: true } });
    if (!inv) throw notFound('Invoice');
    const [logs, access] = await Promise.all([
      db.activityLog.findMany({ where: { entityType: 'Invoice', entityId: id }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, action: true, userId: true, createdAt: true } }),
      db.invoiceAccessLog.findMany({ where: { invoiceId: id }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, action: true, createdAt: true } }),
    ]);
    const userIds = [...new Set(logs.map((l) => l.userId).filter((x): x is string => !!x))];
    const users = userIds.length ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const name = new Map(users.map((u) => [u.id, u.name]));
    const events = [
      ...logs.map((l) => ({ id: `log:${l.id}`, kind: 'audit' as const, action: l.action, actor: l.userId ? name.get(l.userId) ?? null : null, at: l.createdAt })),
      ...access.map((a) => ({ id: `access:${a.id}`, kind: 'access' as const, action: String(a.action), actor: null, at: a.createdAt })),
    ].sort((x, y) => y.at.getTime() - x.at.getTime());
    return { events, remindersSent: inv.remindersSent, lastReminderAt: inv.lastReminderAt, firstViewedAt: inv.firstViewedAt };
  }

  // ------------------------------------------------------------------ issue (post to ledger)

  /** Row-locks the invoice for the rest of the transaction so concurrent issue/void/pay serialize. */
  async lock(tx: Db, orgId: string, id: string) {
    const rows = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ id: string; status: string; contactId: string; total: Prisma.Decimal; balanceDue: Prisma.Decimal; amountPaid: Prisma.Decimal; amountCredited: Prisma.Decimal; number: string }[]>`
      SELECT "id","status"::text AS status,"contactId","total","balanceDue","amountPaid","amountCredited","number" FROM "Invoice" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`;
    if (!rows[0]) throw notFound('Invoice');
    return rows[0];
  }

  /**
   * Issue a draft: assign the official gap-free number, post Dr AR / Cr Revenue / Cr Tax
   * (plus COGS/Inventory and stock movements for tracked products), create the public
   * pay link. Everything happens in ONE transaction: a failure leaves no trace.
   */
  async issue(ctx: AuthContext, id: string): Promise<{ id: string; number: string }> {
    const db = this.prisma.tenant(ctx.orgId);
    const result = await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status !== 'DRAFT') throw conflict('INVOICE_NOT_DRAFT', 'Invoice has already been issued');
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
      await this.assertBaseCurrency(tx, ctx.orgId, inv.currencyCode);
      const number = await this.numbering.next(tx as never, ctx.orgId, 'INVOICE', inv.issueDate);

      const productIds = inv.lines.map((l) => l.productId).filter((x): x is string => !!x);
      const products = productIds.length ? await tx.product.findMany({ where: { id: { in: productIds } } }) : [];
      const pmap = new Map(products.map((p) => [p.id, p]));

      // Revenue by account
      const revenue = new Map<string, Dec>();
      for (const l of inv.lines) {
        const acct = l.accountId ?? pmap.get(l.productId ?? '')?.incomeAccountId ?? 'SALES_REVENUE';
        revenue.set(acct, (revenue.get(acct) ?? ZERO).plus(D(l.lineSubtotal).minus(l.lineDiscount)));
      }
      if (!D(inv.shippingAmount).isZero()) revenue.set('SALES_REVENUE', (revenue.get('SALES_REVENUE') ?? ZERO).plus(inv.shippingAmount));

      // Stock out + COGS for tracked products (default warehouse)
      let cogs = ZERO;
      const tracked = inv.lines.filter((l) => l.productId && pmap.get(l.productId)?.trackInventory);
      if (tracked.length) {
        const warehouse = await tx.warehouse.findFirst({ where: { isDefault: true, isActive: true } });
        if (!warehouse) throw unprocessable('NO_DEFAULT_WAREHOUSE', 'Set a default warehouse to sell tracked inventory');
        for (const l of tracked) {
          const claimed = await tx.stockLevel.updateMany({ where: { productId: l.productId!, warehouseId: warehouse.id, quantity: { gte: l.quantity } }, data: { quantity: { decrement: l.quantity } } });
          if (claimed.count !== 1) throw unprocessable('INSUFFICIENT_STOCK', `Not enough stock for "${l.description}"`, { productId: l.productId });
          const level = await tx.stockLevel.findFirstOrThrow({ where: { productId: l.productId!, warehouseId: warehouse.id } });
          const cost = r4(D(l.quantity).times(level.averageCost));
          cogs = cogs.plus(cost);
          await tx.invoiceLine.update({ where: { id: l.id }, data: { unitCost: level.averageCost } });
          await tx.stockMovement.create({ data: { productId: l.productId!, warehouseId: warehouse.id, type: 'SALE', quantity: D(l.quantity).negated(), unitCost: level.averageCost, totalCost: cost.negated(), balanceAfter: level.quantity, referenceType: 'Invoice', referenceId: id, movedAt: new Date(), createdById: ctx.userId } as never });
        }
      }

      const lines: PostLine[] = [{ account: 'ACCOUNTS_RECEIVABLE', debit: inv.total, contactId: inv.contactId, description: `Invoice ${number}` }];
      for (const [account, amount] of revenue) if (!amount.isZero()) lines.push({ account, credit: amount, description: `Invoice ${number}` });
      if (!D(inv.taxTotal).isZero()) lines.push({ account: 'TAX_PAYABLE', credit: inv.taxTotal, description: `Tax ${number}` });
      if (!cogs.isZero()) {
        lines.push({ account: 'COGS', debit: cogs, description: `COGS ${number}` });
        lines.push({ account: 'INVENTORY', credit: cogs, description: `COGS ${number}` });
      }
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: inv.issueDate, memo: `Invoice ${number}`, sourceType: 'INVOICE', sourceId: id, postingKey: `INVOICE:${id}:POST`, createdById: ctx.userId, lines });

      await tx.invoice.update({ where: { id }, data: { number, status: 'SENT', sentAt: new Date(), journalEntryId: entry.id } });
      await tx.payLink.create({ data: { invoiceId: id, token: this.crypto.token(32) } as never });
      return { id, number };
    });
    await this.events.emit('invoice.issued', { organizationId: ctx.orgId, invoiceId: id });
    await this.webhooks.emit(ctx.orgId, 'invoice.issued', { invoiceId: id, number: result.number }, `invoice.issued:${id}`);
    return result;
  }

  /** Issue if still a draft, then email the customer their secure pay link. */
  async send(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const current = await db.invoice.findUnique({ where: { id }, select: { status: true } });
    if (!current) throw notFound('Invoice');
    if (current.status === 'DRAFT') await this.issue(ctx, id);
    else if (current.status === 'VOID') throw conflict('INVOICE_VOID', 'A void invoice cannot be sent');
    const inv = await this.get(ctx, id);
    if (inv.contact.email) {
      const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, defaultLocale: true } });
      const locale = (await db.contact.findUnique({ where: { id: inv.contactId }, select: { preferredLocale: true } }))?.preferredLocale ?? org.defaultLocale;
      await this.mail.enqueue({
        organizationId: ctx.orgId, to: inv.contact.email, templateKey: 'invoice.send', locale, entityType: 'Invoice', entityId: id,
        vars: { contact: { name: inv.contact.name }, org: { name: org.name }, invoice: { number: inv.number, total: inv.total.toFixed(2), dueDate: inv.dueDate.toISOString().slice(0, 10), payUrl: inv.payUrl } },
      });
    }
    return inv;
  }

  // ------------------------------------------------------------------ void (by reversal)

  async void(ctx: AuthContext, id: string, reason: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status === 'VOID') throw conflict('INVOICE_VOID', 'Invoice is already void');
      await this.releaseBilledTime(tx, id);
      if (locked.status === 'DRAFT') {
        await tx.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidReason: reason } });
        return;
      }
      if (!D(locked.amountPaid).isZero() || !D(locked.amountCredited).isZero()) {
        throw conflict('INVOICE_HAS_PAYMENTS', 'Invoices with payments or credits cannot be voided. Refund the payment or issue a credit note.');
      }
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, select: { journalEntryId: true, lines: { select: { id: true, productId: true, quantity: true, unitCost: true } } } });
      if (inv.journalEntryId) await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: inv.journalEntryId, date: toDate(todayStr()), reason: `Invoice ${locked.number} voided: ${reason}`, createdById: ctx.userId });
      // Return stock for tracked lines
      const moves = await tx.stockMovement.findMany({ where: { referenceType: 'Invoice', referenceId: id, type: 'SALE' } });
      for (const m of moves) {
        const qty = D(m.quantity).abs();
        const level = await tx.stockLevel.update({ where: { productId_warehouseId: { productId: m.productId, warehouseId: m.warehouseId } }, data: { quantity: { increment: qty } } });
        await tx.stockMovement.create({ data: { productId: m.productId, warehouseId: m.warehouseId, type: 'SALE_RETURN', quantity: qty, unitCost: m.unitCost, totalCost: D(m.totalCost).abs(), balanceAfter: level.quantity, referenceType: 'Invoice', referenceId: id, reason: `Void ${locked.number}`, movedAt: new Date(), createdById: ctx.userId } as never });
      }
      await tx.payLink.updateMany({ where: { invoiceId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidReason: reason, balanceDue: 0 } });
    });
    await this.events.emit('invoice.voided', { organizationId: ctx.orgId, invoiceId: id });
    await this.webhooks.emit(ctx.orgId, 'invoice.voided', { invoiceId: id }, `invoice.voided:${id}`);
    return this.get(ctx, id);
  }
}
