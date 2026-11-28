import { Injectable } from '@nestjs/common';
import { Prisma, type PaymentMethod } from '@prisma/client';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, DomainError, forbidden, notFound, unprocessable } from '../common/errors.js';
import { computeTotals, D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { StockService, asStockTx } from '../inventory/stock.service.js';
import { InvoicePaymentsService, type AppliedPayment } from '../invoicing/invoice-payments.service.js';
import { InvoicesService } from '../invoicing/invoices.service.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { advisoryLock, drawerAccount, lockSession } from './pos.service.js';
import type { ReturnBody, SaleBody, salesQuery } from './pos.schemas.js';
import { renderReturnReceipt, renderSaleReceipt, type ReceiptReturn, type ReceiptSale } from './receipt.js';
import type { z } from 'zod';

export const WALK_IN_CODE = 'WALK-IN';
const RET_PREFIX = 'POSRET:';

const parseJson = (s: string | null | undefined): Record<string, string> => {
  try {
    return s ? (JSON.parse(s) as Record<string, string>) : {};
  } catch {
    return {};
  }
};

/**
 * Point-of-sale checkout. A sale is ONE database transaction that creates a PAID invoice (source POS), takes the
 * stock out of the register's warehouse (`StockService.adjust`), posts revenue/tax and COGS to the ledger and applies
 * every tender through `InvoicePaymentsService.applyInTx` (the single place money meets an invoice). Either all of it
 * commits or none of it does, and a retry with the same idempotency key returns the original sale.
 */
@Injectable()
export class PosSalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly invoices: InvoicesService,
    private readonly payments: InvoicePaymentsService,
    private readonly stock: StockService,
  ) {}

  private async walkInContact(orgId: string): Promise<string> {
    const db = this.prisma.tenant(orgId);
    const found = await db.contact.findFirst({ where: { code: WALK_IN_CODE, deletedAt: null }, select: { id: true } });
    if (found) return found.id;
    return db.$transaction(async (tx) => {
      await advisoryLock(tx, `pos-walkin:${orgId}`);
      const again = await tx.contact.findFirst({ where: { code: WALK_IN_CODE, deletedAt: null }, select: { id: true } });
      if (again) return again.id;
      const c = await tx.contact.create({ data: { type: 'PERSON', name: 'Walk-in customer', code: WALK_IN_CODE, isCustomer: true } as never });
      return c.id;
    });
  }

  // ------------------------------------------------------------------ sale

  async sale(ctx: AuthContext, dto: SaleBody) {
    const orgId = ctx.orgId;
    const db = this.prisma.tenant(orgId);
    const canManage = ctx.permissions.has('pos:manage');
    // Fail fast (and create nothing) when the shift does not exist in this organization.
    if (!(await db.posSession.findUnique({ where: { id: dto.sessionId }, select: { id: true } }))) throw notFound('POS session');
    const walkInId = dto.contactId ? null : await this.walkInContact(orgId);

    const outcome = await db.$transaction(async (tx) => {
      await advisoryLock(tx, `pos-sale:${orgId}:${dto.idempotencyKey}`);
      const replay = await tx.payment.findFirst({ where: { idempotencyKey: `POS:${dto.idempotencyKey}:0` }, include: { allocations: { select: { invoiceId: true } } } });
      if (replay?.allocations[0]?.invoiceId) return { replayed: true as const, invoiceId: replay.allocations[0].invoiceId, applied: [] as (AppliedPayment & { amount: Dec })[] };

      const session = await lockSession(tx, orgId, dto.sessionId, 'share');
      if (session.status !== 'OPEN') throw conflict('SESSION_CLOSED', 'This shift is closed; open a new shift to sell');
      const register = await tx.posRegister.findUniqueOrThrow({ where: { id: session.registerId } });
      if (!register.isActive) throw conflict('REGISTER_INACTIVE', 'This register is inactive');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { baseCurrencyCode: true } });

      let contactId: string | null = walkInId;
      if (dto.contactId) {
        const c = await tx.contact.findFirst({ where: { id: dto.contactId, deletedAt: null }, select: { id: true } });
        if (!c) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
        contactId = c.id;
      }

      // ---- lines: catalogue items are priced by the server; only managers may override a price or sell open items
      const productIds = [...new Set(dto.lines.map((l) => l.productId).filter((x): x is string => !!x))];
      const products = productIds.length ? await tx.product.findMany({ where: { id: { in: productIds }, deletedAt: null, isActive: true, isSellable: true } }) : [];
      if (products.length !== productIds.length) throw badRequest('PRODUCT_NOT_FOUND', 'One or more products are not available for sale');
      const pmap = new Map(products.map((p) => [p.id, p]));
      const cartPct = D(dto.discountPercent);
      const lineInput = dto.lines.map((l) => {
        const p = l.productId ? pmap.get(l.productId) : undefined;
        if (!p) {
          if (!l.description || l.unitPrice === undefined) throw badRequest('INVALID_LINE', 'An open item needs a description and a price');
          if (!canManage) throw forbidden('MISSING_PERMISSION', 'Missing permission: pos:manage (required to sell open items)');
        }
        const price = p && !canManage ? D(p.salePrice) : D(l.unitPrice ?? p!.salePrice);
        // combined discount: 100 - (100 - line%) x (100 - cart%) / 100
        const effective = D(100).minus(D(100).minus(l.discountPercent).times(D(100).minus(cartPct)).dividedBy(100));
        return { productId: p?.id, description: p ? p.name : l.description!, quantity: l.quantity, unit: p?.unit, unitPrice: price.toFixed(4), discountPercent: r4(effective).toFixed(4), taxRateId: canManage ? l.taxRateId : undefined };
      });
      const prepared = await this.invoices.prepareLines(tx, lineInput);
      const totals = computeTotals(prepared);
      if (!totals.total.isPositive()) throw unprocessable('EMPTY_SALE', 'The sale total must be greater than zero');

      // ---- tenders: non-cash is exact, cash may exceed what is due (change)
      let cashHanded = ZERO;
      let nonCash = ZERO;
      for (const t of dto.tenders) {
        if (t.method === 'CASH') cashHanded = cashHanded.plus(t.amount);
        else nonCash = nonCash.plus(t.amount);
      }
      if (nonCash.greaterThan(totals.total)) throw unprocessable('TENDER_EXCEEDS_TOTAL', 'Card, QR and transfer payments cannot exceed the sale total', { total: totals.total.toFixed(4) });
      const cashDue = totals.total.minus(nonCash);
      if (cashDue.isZero() && cashHanded.greaterThan(0)) throw unprocessable('TENDER_EXCEEDS_TOTAL', 'The sale is already fully covered; remove the cash tender', { total: totals.total.toFixed(4) });
      if (cashHanded.lessThan(cashDue)) throw unprocessable('INSUFFICIENT_TENDER', `Tendered ${cashHanded.plus(nonCash).toFixed(4)} is less than the total ${totals.total.toFixed(4)}`, { total: totals.total.toFixed(4), tendered: cashHanded.plus(nonCash).toFixed(4) });
      const change = cashHanded.minus(cashDue);

      // ---- the invoice (issued, so it carries its official number and ledger posting)
      const today = new Date();
      const number = await this.numbering.next(tx as never, orgId, 'INVOICE', today);
      const inv = await tx.invoice.create({
        data: {
          number, contactId: contactId as string, status: 'SENT', source: 'POS', reference: `POS ${register.code}`, issueDate: toDate(todayStr()), dueDate: toDate(todayStr()), currencyCode: org.baseCurrencyCode, notes: dto.notes,
          subtotal: totals.subtotal, discountTotal: totals.discountTotal, taxTotal: totals.taxTotal, total: totals.total, balanceDue: totals.total, sentAt: today, posSessionId: session.id, createdById: ctx.userId,
          lines: { create: prepared.map((l, i) => ({ position: i + 1, productId: l.productId, accountId: l.accountId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineDiscount: l.lineDiscount, lineTax: l.lineTax, lineTotal: l.lineTotal })) },
        } as never,
        include: { lines: { orderBy: { position: 'asc' } } },
      });

      // ---- stock out (register warehouse) + COGS at the movement's cost
      let cogs = ZERO;
      const tracked = inv.lines.filter((l) => l.productId && pmap.get(l.productId)?.trackInventory).sort((a, b) => (a.productId! < b.productId! ? -1 : a.productId! > b.productId! ? 1 : a.position - b.position));
      if (tracked.length) {
        const warehouseId = register.warehouseId ?? (await tx.warehouse.findFirst({ where: { isDefault: true, isActive: true }, select: { id: true } }))?.id;
        if (!warehouseId) throw unprocessable('NO_WAREHOUSE', 'Assign a warehouse to this register (or set a default warehouse) to sell tracked stock');
        for (const l of tracked) {
          try {
            const m = await this.stock.adjust(asStockTx(tx), { organizationId: orgId, productId: l.productId!, warehouseId, type: 'POS_SALE', quantityDelta: D(l.quantity).negated(), referenceType: 'Invoice', referenceId: inv.id, createdById: ctx.userId });
            cogs = cogs.plus(m.totalCost);
            await tx.invoiceLine.update({ where: { id: l.id }, data: { unitCost: m.unitCost } });
          } catch (e) {
            if (e instanceof DomainError && e.code === 'INSUFFICIENT_STOCK') throw unprocessable('INSUFFICIENT_STOCK', `Not enough stock for "${l.description}"`, { productId: l.productId, description: l.description, detail: e.message });
            throw e;
          }
        }
      }

      // ---- ledger: revenue + tax against AR (same posting key as a normal invoice so every report treats it alike)
      const revenue = new Map<string, Dec>();
      for (const l of inv.lines) {
        const acct = l.accountId ?? pmap.get(l.productId ?? '')?.incomeAccountId ?? 'SALES_REVENUE';
        revenue.set(acct, (revenue.get(acct) ?? ZERO).plus(D(l.lineSubtotal).minus(l.lineDiscount)));
      }
      const post: PostLine[] = [{ account: 'ACCOUNTS_RECEIVABLE', debit: inv.total, contactId: inv.contactId, description: `POS sale ${number}` }];
      for (const [account, amount] of revenue) if (!amount.isZero()) post.push({ account, credit: amount, description: `POS sale ${number}` });
      if (!D(inv.taxTotal).isZero()) post.push({ account: 'TAX_PAYABLE', credit: inv.taxTotal, description: `Tax ${number}` });
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: orgId, date: inv.issueDate, memo: `POS sale ${number}`, sourceType: 'INVOICE', sourceId: inv.id, postingKey: `INVOICE:${inv.id}:POST`, createdById: ctx.userId, lines: post });
      await tx.invoice.update({ where: { id: inv.id }, data: { journalEntryId: entry.id } });
      if (!cogs.isZero()) {
        await this.ledger.post(asLedgerTx(tx), {
          organizationId: orgId, date: inv.issueDate, memo: `COGS ${number}`, sourceType: 'POS', sourceId: inv.id, postingKey: `POSCOGS:${inv.id}`, createdById: ctx.userId,
          lines: [{ account: 'COGS', debit: cogs, description: `COGS ${number}` }, { account: 'INVENTORY', credit: cogs, description: `COGS ${number}` }],
        });
      }

      // ---- money: every tender through InvoicePaymentsService
      const toApply: { method: PaymentMethod; amount: Dec; bankAccountId?: string; reference?: string; notes?: string }[] = dto.tenders
        .filter((t) => t.method !== 'CASH')
        .map((t) => ({ method: t.method as PaymentMethod, amount: D(t.amount), bankAccountId: t.bankAccountId, reference: t.reference }));
      if (cashDue.greaterThan(0)) {
        const drawer = await drawerAccount(tx, register);
        const ref = dto.tenders.find((t) => t.method === 'CASH')?.reference;
        toApply.push({ method: 'CASH', amount: cashDue, bankAccountId: drawer.id, reference: ref, notes: JSON.stringify({ tendered: cashHanded.toFixed(4), change: change.toFixed(4) }) });
      }
      const applied: (AppliedPayment & { amount: Dec })[] = [];
      for (const [i, t] of toApply.entries()) {
        applied.push({ ...(await this.payments.applyInTx(tx, { organizationId: orgId, invoiceId: inv.id, amount: t.amount, method: t.method, bankAccountId: t.bankAccountId, reference: t.reference, notes: t.notes, idempotencyKey: `POS:${dto.idempotencyKey}:${i}`, createdById: ctx.userId, posSessionId: session.id })), amount: t.amount });
      }
      return { replayed: false as const, invoiceId: inv.id, applied };
    }, { timeout: 30_000, maxWait: 10_000 });

    for (const a of outcome.applied) {
      if (a.created) await this.payments.afterCommit(orgId, outcome.invoiceId, a.paymentId, a.paidFully, a.amount);
    }
    return { ...(await this.detail(ctx, outcome.invoiceId)), replayed: outcome.replayed };
  }

  // ------------------------------------------------------------------ read

  async list(ctx: AuthContext, q: PageQuery & z.infer<typeof salesQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.InvoiceWhereInput = {
      source: 'POS',
      ...(q.sessionId ? { posSessionId: q.sessionId } : {}),
      ...(q.registerId ? { posSession: { registerId: q.registerId } } : {}),
      ...(q.from || q.to ? { issueDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.invoice.findMany({ where, orderBy: { createdAt: 'desc' }, select: { id: true, number: true, status: true, issueDate: true, createdAt: true, total: true, amountCredited: true, currencyCode: true, posSessionId: true, contact: { select: { id: true, name: true, code: true } }, allocations: { select: { payment: { select: { method: true, amount: true, direction: true } } } } }, ...skipTake(q) }),
      db.invoice.count({ where }),
    ]);
    return paged(items.map(({ allocations, ...r }) => ({ ...r, isWalkIn: r.contact.code === WALK_IN_CODE, methods: [...new Set(allocations.map((a) => a.payment.method))] })), total, q);
  }

  /** Full sale view: lines (with how much of each was already returned), tenders, change, returns. Powers the receipt dialog and the returns screen. */
  async detail(ctx: AuthContext, invoiceId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const inv = await db.invoice.findFirst({
      where: { id: invoiceId, source: 'POS' },
      include: { lines: { orderBy: { position: 'asc' } }, contact: { select: { id: true, name: true, code: true } }, allocations: { include: { payment: true } }, posSession: { include: { register: true } } },
    });
    if (!inv) throw notFound('Sale');
    const [org, cashier, creditNotes] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, legalName: true, taxId: true, addressLine1: true, city: true, phone: true, timezone: true } }),
      inv.createdById ? this.prisma.user.findUnique({ where: { id: inv.createdById }, select: { name: true } }) : null,
      db.creditNote.findMany({ where: { invoiceId, notes: { startsWith: RET_PREFIX } }, include: { lines: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    const returnedQty = new Map<number, Dec>();
    for (const cn of creditNotes) for (const l of cn.lines) returnedQty.set(l.position, (returnedQty.get(l.position) ?? ZERO).plus(l.quantity));
    const inbound = inv.allocations.map((a) => a.payment).filter((p) => p.direction === 'INBOUND').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const refundSums = await db.payment.groupBy({ by: ['refundOfPaymentId'], where: { refundOfPaymentId: { in: inbound.map((p) => p.id) } }, _sum: { amount: true } });
    const payments = inbound.map((p) => {
      const meta = parseJson(p.notes);
      return { id: p.id, number: p.number, method: p.method, amount: D(p.amount).toFixed(4), reference: p.reference, status: p.status, tendered: meta.tendered, change: meta.change, refunded: D(refundSums.find((r) => r.refundOfPaymentId === p.id)?._sum.amount ?? 0).toFixed(4) };
    });
    const changeDue = payments.reduce<Dec>((s, p) => s.plus(p.change ?? 0), ZERO);
    const tenderedTotal = payments.reduce<Dec>((s, p) => s.plus(p.tendered ?? p.amount), ZERO);
    const reg = inv.posSession?.register ?? null;
    return {
      id: inv.id, number: inv.number, status: inv.status, issueDate: inv.issueDate, createdAt: inv.createdAt, currencyCode: inv.currencyCode,
      subtotal: D(inv.subtotal).toFixed(4), discountTotal: D(inv.discountTotal).toFixed(4), taxTotal: D(inv.taxTotal).toFixed(4), total: D(inv.total).toFixed(4), amountPaid: D(inv.amountPaid).toFixed(4), amountCredited: D(inv.amountCredited).toFixed(4),
      sessionId: inv.posSessionId, register: reg ? { id: reg.id, name: reg.name, code: reg.code, receiptHeader: reg.receiptHeader, receiptFooter: reg.receiptFooter } : null,
      cashierName: cashier?.name ?? null, customer: { id: inv.contact.id, name: inv.contact.name, isWalkIn: inv.contact.code === WALK_IN_CODE }, org,
      lines: inv.lines.map((l) => ({ position: l.position, productId: l.productId, description: l.description, quantity: D(l.quantity).toFixed(4), unit: l.unit, unitPrice: D(l.unitPrice).toFixed(4), discountPercent: D(l.discountPercent).toFixed(4), lineDiscount: D(l.lineDiscount).toFixed(4), lineTax: D(l.lineTax).toFixed(4), lineTotal: D(l.lineTotal).toFixed(4), returnedQuantity: (returnedQty.get(l.position) ?? ZERO).toFixed(4) })),
      payments, tenderedTotal: tenderedTotal.toFixed(4), changeDue: changeDue.toFixed(4),
      returns: creditNotes.map((c) => ({ id: c.id, number: c.number, total: D(c.total).toFixed(4), createdAt: c.createdAt, reason: c.reason })),
    };
  }

  async receiptHtml(ctx: AuthContext, invoiceId: string): Promise<string> {
    const d = await this.detail(ctx, invoiceId);
    const receipt: ReceiptSale = {
      number: d.number, issueDate: d.issueDate, createdAt: d.createdAt, currencyCode: d.currencyCode, org: d.org, register: d.register, cashierName: d.cashierName, customerName: d.customer.name, isWalkIn: d.customer.isWalkIn,
      lines: d.lines, subtotal: d.subtotal, discountTotal: d.discountTotal, taxTotal: d.taxTotal, total: d.total, payments: d.payments, tenderedTotal: d.tenderedTotal, changeDue: d.changeDue,
    };
    return renderSaleReceipt(receipt);
  }

  // ------------------------------------------------------------------ returns (credit note + refund)

  async returnSale(ctx: AuthContext, invoiceId: string, dto: ReturnBody) {
    const orgId = ctx.orgId;
    const db = this.prisma.tenant(orgId);
    const noteKey = `${RET_PREFIX}${dto.idempotencyKey}`;

    const out = await db.$transaction(async (tx) => {
      await advisoryLock(tx, `pos-return:${orgId}:${dto.idempotencyKey}`);
      const replay = await tx.creditNote.findFirst({ where: { notes: noteKey }, select: { id: true } });
      if (replay) return { creditNoteId: replay.id, replayed: true };

      const session = await lockSession(tx, orgId, dto.sessionId, 'share');
      if (session.status !== 'OPEN') throw conflict('SESSION_CLOSED', 'This shift is closed; open a shift to process returns');
      const register = await tx.posRegister.findUniqueOrThrow({ where: { id: session.registerId } });
      const locked = await this.invoices.lock(tx, orgId, invoiceId);
      const inv = await tx.invoice.findFirst({ where: { id: invoiceId, source: 'POS' }, include: { lines: { orderBy: { position: 'asc' } } } });
      if (!inv || locked.status === 'VOID' || locked.status === 'DRAFT') throw notFound('Sale');

      // previous returns, by invoice-line position
      const prior = await tx.creditNote.findMany({ where: { invoiceId, notes: { startsWith: RET_PREFIX } }, include: { lines: true } });
      const prevQty = new Map<number, Dec>();
      const prevNet = new Map<number, Dec>();
      const prevTax = new Map<number, Dec>();
      for (const cn of prior) for (const l of cn.lines) {
        prevQty.set(l.position, (prevQty.get(l.position) ?? ZERO).plus(l.quantity));
        prevNet.set(l.position, (prevNet.get(l.position) ?? ZERO).plus(l.lineSubtotal));
        prevTax.set(l.position, (prevTax.get(l.position) ?? ZERO).plus(l.lineTax));
      }
      const productIds = inv.lines.map((l) => l.productId).filter((x): x is string => !!x);
      const products = productIds.length ? await tx.product.findMany({ where: { id: { in: productIds } } }) : [];
      const pmap = new Map(products.map((p) => [p.id, p]));

      const seen = new Set<number>();
      const cnLines: { position: number; productId: string | null; description: string; quantity: Dec; unitPrice: Dec; taxRateId: string | null; taxPercent: Dec; net: Dec; tax: Dec; restock: boolean; unitCost: Dec | null; accountId: string }[] = [];
      for (const r of dto.lines) {
        if (seen.has(r.position)) throw badRequest('DUPLICATE_LINE', `Line ${r.position} appears twice`);
        seen.add(r.position);
        const l = inv.lines.find((x) => x.position === r.position);
        if (!l) throw badRequest('LINE_NOT_FOUND', `This sale has no line ${r.position}`);
        const qty = D(r.quantity);
        const remaining = D(l.quantity).minus(prevQty.get(l.position) ?? ZERO);
        if (qty.greaterThan(remaining)) throw unprocessable('RETURN_EXCEEDS_SOLD', `Only ${remaining.toFixed(4)} of "${l.description}" can still be returned`, { position: l.position, remaining: remaining.toFixed(4) });
        const netSold = D(l.lineSubtotal).minus(l.lineDiscount);
        const remNet = netSold.minus(prevNet.get(l.position) ?? ZERO);
        const remTax = D(l.lineTax).minus(prevTax.get(l.position) ?? ZERO);
        const full = qty.equals(remaining);
        const net = full ? remNet : r4(netSold.times(qty).dividedBy(l.quantity));
        const tax = full ? remTax : r4(D(l.lineTax).times(qty).dividedBy(l.quantity));
        const p = l.productId ? pmap.get(l.productId) : undefined;
        cnLines.push({ position: l.position, productId: l.productId, description: l.description, quantity: qty, unitPrice: r4(net.dividedBy(qty)), taxRateId: l.taxRateId, taxPercent: D(l.taxPercent), net, tax, restock: r.restock && !!p?.trackInventory, unitCost: l.unitCost ? D(l.unitCost) : null, accountId: l.accountId ?? p?.incomeAccountId ?? 'SALES_REVENUE' });
      }
      const subtotal = cnLines.reduce<Dec>((s, l) => s.plus(l.net), ZERO);
      const taxTotal = cnLines.reduce<Dec>((s, l) => s.plus(l.tax), ZERO);
      const total = subtotal.plus(taxTotal);
      if (!total.isPositive()) throw unprocessable('EMPTY_RETURN', 'The return total must be greater than zero');
      if (total.greaterThan(locked.amountPaid)) throw unprocessable('REFUND_EXCEEDS_PAID', `The refund ${total.toFixed(4)} exceeds what was paid on this sale (${D(locked.amountPaid).toFixed(4)})`);

      // ---- credit note (issued and fully applied to the sale: the customer is paid back right away)
      const cnNumber = await this.numbering.next(tx as never, orgId, 'CREDIT_NOTE');
      const today = toDate(todayStr());
      const cn = await tx.creditNote.create({
        data: {
          number: cnNumber, contactId: inv.contactId, invoiceId, status: 'APPLIED', issueDate: today, currencyCode: inv.currencyCode, reason: dto.reason, notes: noteKey,
          subtotal, taxTotal, total, amountApplied: total, balance: 0, createdById: ctx.userId,
          lines: { create: cnLines.map((l) => ({ position: l.position, productId: l.productId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.net, lineTax: l.tax, lineTotal: l.net.plus(l.tax) })) },
        } as never,
      });
      const revenue = new Map<string, Dec>();
      for (const l of cnLines) revenue.set(l.accountId, (revenue.get(l.accountId) ?? ZERO).plus(l.net));
      const lines: PostLine[] = [{ account: 'ACCOUNTS_RECEIVABLE', credit: total, contactId: inv.contactId, description: `Credit note ${cnNumber}` }];
      for (const [account, amount] of revenue) if (!amount.isZero()) lines.push({ account, debit: amount, description: `Credit note ${cnNumber}` });
      if (!taxTotal.isZero()) lines.push({ account: 'TAX_PAYABLE', debit: taxTotal, description: `Tax ${cnNumber}` });
      const cnEntry = await this.ledger.post(asLedgerTx(tx), { organizationId: orgId, date: today, memo: `Credit note ${cnNumber} (POS return of ${inv.number})`, sourceType: 'CREDIT_NOTE', sourceId: cn.id, postingKey: `CREDIT_NOTE:${cn.id}:POST`, createdById: ctx.userId, lines });
      await tx.creditNote.update({ where: { id: cn.id }, data: { journalEntryId: cnEntry.id } });
      await tx.creditNoteAllocation.create({ data: { creditNoteId: cn.id, invoiceId, amount: total, appliedById: ctx.userId } as never });

      // ---- stock back in (at the cost it left with) and COGS reversed
      const restockLines = cnLines.filter((l) => l.restock).sort((a, b) => (a.productId! < b.productId! ? -1 : 1));
      let cogsBack = ZERO;
      if (restockLines.length) {
        const sold = await tx.stockMovement.findMany({ where: { referenceType: 'Invoice', referenceId: invoiceId, type: 'POS_SALE' } });
        for (const l of restockLines) {
          const wh = sold.find((m) => m.productId === l.productId)?.warehouseId ?? register.warehouseId ?? (await tx.warehouse.findFirst({ where: { isDefault: true, isActive: true }, select: { id: true } }))?.id;
          if (!wh) throw unprocessable('NO_WAREHOUSE', 'No warehouse to return the stock to');
          const m = await this.stock.adjust(asStockTx(tx), { organizationId: orgId, productId: l.productId!, warehouseId: wh, type: 'SALE_RETURN', quantityDelta: l.quantity, unitCost: l.unitCost ?? undefined, referenceType: 'CreditNote', referenceId: cn.id, reason: `POS return ${cnNumber}`, createdById: ctx.userId });
          cogsBack = cogsBack.plus(m.totalCost);
        }
        if (!cogsBack.isZero()) {
          await this.ledger.post(asLedgerTx(tx), {
            organizationId: orgId, date: today, memo: `COGS reversal ${cnNumber}`, sourceType: 'POS', sourceId: cn.id, postingKey: `POSCOGSRET:${cn.id}`, createdById: ctx.userId,
            lines: [{ account: 'INVENTORY', debit: cogsBack, description: `COGS reversal ${cnNumber}` }, { account: 'COGS', credit: cogsBack, description: `COGS reversal ${cnNumber}` }],
          });
        }
      }

      // ---- refund: split across the original tenders (same method first), each capped by what it still holds
      const originals = await tx.payment.findMany({ where: { direction: 'INBOUND', status: { in: ['COMPLETED', 'PARTIALLY_REFUNDED'] }, allocations: { some: { invoiceId } } }, include: { refunds: { select: { amount: true } } }, orderBy: { createdAt: 'asc' } });
      originals.sort((a, b) => Number(b.method === dto.method) - Number(a.method === dto.method));
      let left = total;
      const refunds: { number: string; method: PaymentMethod; amount: Dec }[] = [];
      for (const o of originals) {
        if (left.isZero()) break;
        const cap = D(o.amount).minus(o.refunds.reduce<Dec>((s, r) => s.plus(r.amount), ZERO));
        const part = Prisma.Decimal.min(cap, left);
        if (!part.isPositive()) continue;
        const bank = dto.method === 'CASH' ? await drawerAccount(tx, register) : await tx.bankAccount.findFirst({ where: { id: dto.bankAccountId ?? o.bankAccountId ?? '', isActive: true } });
        if (!bank) throw badRequest('NO_BANK_ACCOUNT', 'Choose the account the refund is paid from');
        const number = await this.numbering.next(tx as never, orgId, 'PAYMENT');
        const refund = await tx.payment.create({ data: { number, direction: 'OUTBOUND', contactId: inv.contactId, bankAccountId: bank.id, method: dto.method, status: 'COMPLETED', paymentDate: today, amount: part, currencyCode: o.currencyCode, reference: `${cnNumber}: ${dto.reason}`.slice(0, 120), refundOfPaymentId: o.id, posSessionId: session.id, idempotencyKey: `${noteKey}:${refunds.length}`, createdById: ctx.userId } as never });
        const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: orgId, date: today, memo: `Refund ${number} of ${o.number}`, sourceType: 'PAYMENT', sourceId: refund.id, postingKey: `REFUND:${refund.id}:POST`, createdById: ctx.userId,
          lines: [{ account: 'ACCOUNTS_RECEIVABLE', debit: part, contactId: inv.contactId, description: `Refund ${number}` }, { account: bank.accountId, credit: part, description: `Refund ${number}` }] });
        await tx.payment.update({ where: { id: refund.id }, data: { journalEntryId: entry.id } });
        const refundedNow = o.refunds.reduce<Dec>((s, r) => s.plus(r.amount), ZERO).plus(part);
        await tx.payment.update({ where: { id: o.id }, data: { status: refundedNow.equals(o.amount) ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
        refunds.push({ number, method: dto.method, amount: part });
        left = left.minus(part);
      }
      if (!left.isZero()) throw unprocessable('REFUND_EXCEEDS_PAID', 'The original payments no longer cover this refund');

      // ---- the sale's own sub-ledger: refunded money leaves amountPaid, the credit note enters amountCredited
      const paid = D(locked.amountPaid).minus(total);
      const credited = D(locked.amountCredited).plus(total);
      await tx.invoice.update({ where: { id: invoiceId }, data: { amountPaid: paid, amountCredited: credited, balanceDue: D(locked.total).minus(paid).minus(credited) } });
      return { creditNoteId: cn.id, replayed: false };
    }, { timeout: 30_000, maxWait: 10_000 });

    return { ...(await this.returnDetail(ctx, out.creditNoteId)), replayed: out.replayed };
  }

  async returnDetail(ctx: AuthContext, creditNoteId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cn = await db.creditNote.findFirst({ where: { id: creditNoteId, notes: { startsWith: RET_PREFIX } }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!cn || !cn.invoiceId) throw notFound('Return');
    const [inv, refunds, org, cashier] = await Promise.all([
      db.invoice.findUniqueOrThrow({ where: { id: cn.invoiceId }, select: { id: true, number: true, posSession: { select: { register: { select: { name: true, code: true, receiptHeader: true, receiptFooter: true } } } } } }),
      db.payment.findMany({ where: { direction: 'OUTBOUND', idempotencyKey: { startsWith: `${cn.notes}:` } }, orderBy: { createdAt: 'asc' }, select: { number: true, method: true, amount: true } }),
      db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, legalName: true, taxId: true, addressLine1: true, city: true, phone: true, timezone: true } }),
      cn.createdById ? this.prisma.user.findUnique({ where: { id: cn.createdById }, select: { name: true } }) : null,
    ]);
    return {
      id: cn.id, number: cn.number, reason: cn.reason, createdAt: cn.createdAt, currencyCode: cn.currencyCode, invoiceId: inv.id, originalNumber: inv.number,
      subtotal: D(cn.subtotal).toFixed(4), taxTotal: D(cn.taxTotal).toFixed(4), total: D(cn.total).toFixed(4),
      lines: cn.lines.map((l) => ({ position: l.position, description: l.description, quantity: D(l.quantity).toFixed(4), lineTotal: D(l.lineTotal).toFixed(4) })),
      refunds: refunds.map((r) => ({ number: r.number, method: r.method as string, amount: D(r.amount).toFixed(4) })),
      register: inv.posSession?.register ?? null, org, cashierName: cashier?.name ?? null,
    };
  }

  async returnReceiptHtml(ctx: AuthContext, creditNoteId: string): Promise<string> {
    const d = await this.returnDetail(ctx, creditNoteId);
    const r: ReceiptReturn = { number: d.number, originalNumber: d.originalNumber, createdAt: d.createdAt, currencyCode: d.currencyCode, org: d.org, register: d.register, cashierName: d.cashierName, reason: d.reason, lines: d.lines, subtotal: d.subtotal, taxTotal: d.taxTotal, total: d.total, refunds: d.refunds };
    return renderReturnReceipt(r);
  }
}

export type { TenantTx };
