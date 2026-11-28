import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable, DomainError } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { allowed, dayOf, out, parseSort } from '../inventory/shared.js';
import { asStockTx, StockService } from '../inventory/stock.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDays, assertBaseCurrency, billingState, defaultWarehouse, loadActiveWarehouse, loadSupplier, prepareBillLines, raw, sumLines, syncPoBilledStatus, type Db, type PreparedBillLine } from './helpers.js';
import type { agingQuery, billCreate, billListQuery, billPatch, billPostBody, convertBody } from './purchasing.schemas.js';

const OPEN = ['OPEN', 'PARTIALLY_PAID'] as const;
const BILLABLE_PO = ['APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED', 'CLOSED'];

/** Overdue is derived from the due date, never stored. */
export function effectiveStatus(status: string, dueDate: Date, balanceDue: Prisma.Decimal.Value, today = todayStr()) {
  return (status === 'OPEN' || status === 'PARTIALLY_PAID') && D(balanceDue).greaterThan(0) && dayOf(dueDate)! < today ? 'OVERDUE' : status;
}

@Injectable()
export class BillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly stock: StockService,
  ) {}

  /** Row-locks the bill so post / void / pay serialize. */
  async lock(tx: Db, orgId: string, id: string) {
    const rows = await raw(tx).$queryRaw<{ id: string; status: string; number: string; supplierId: string; purchaseOrderId: string | null; total: Prisma.Decimal; balanceDue: Prisma.Decimal; amountPaid: Prisma.Decimal; journalEntryId: string | null }[]>`
      SELECT "id", "status"::text AS status, "number", "supplierId", "purchaseOrderId", "total", "balanceDue", "amountPaid", "journalEntryId" FROM "Bill" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`;
    if (!rows[0]) throw notFound('Bill');
    return rows[0];
  }

  private rowsOf(lines: PreparedBillLine[]) {
    return lines.map((l, i) => ({ position: i + 1, productId: l.productId, accountId: l.accountId, description: l.description, quantity: l.quantity, unitCost: l.unitCost, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineTax: l.lineTax, lineTotal: l.lineTotal }));
  }

  private async assertUniqueSupplierInvoice(db: Db, supplierId: string, number: string | null | undefined, selfId?: string) {
    if (!number?.trim()) return;
    const dup = await db.bill.findFirst({ where: { supplierId, supplierInvoiceNumber: { equals: number.trim(), mode: 'insensitive' }, status: { not: 'VOID' }, ...(selfId ? { id: { not: selfId } } : {}) }, select: { id: true, number: true } });
    if (dup) throw conflict('DUPLICATE_SUPPLIER_INVOICE', `This supplier invoice number is already recorded on bill ${dup.number}`, { billId: dup.id });
  }

  private decorate<T extends { status: string; dueDate: Date; balanceDue: Prisma.Decimal; billDate: Date }>(b: T) {
    const today = todayStr();
    const eff = effectiveStatus(b.status, b.dueDate, b.balanceDue, today);
    const daysOverdue = eff === 'OVERDUE' ? Math.floor((toDate(today).getTime() - b.dueDate.getTime()) / 86_400_000) : 0;
    return { ...b, billDate: dayOf(b.billDate), dueDate: dayOf(b.dueDate), effectiveStatus: eff, daysOverdue };
  }

  // ------------------------------------------------------------------ reads

  async list(ctx: AuthContext, q: z.infer<typeof billListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const today = toDate(todayStr());
    const and: Prisma.BillWhereInput[] = [];
    if (q.status === 'OVERDUE') and.push({ status: { in: [...OPEN] }, dueDate: { lt: today } });
    else if (q.status === 'OPEN' || q.status === 'PARTIALLY_PAID') and.push({ status: q.status, dueDate: { gte: today } });
    else if (q.status) and.push({ status: q.status });
    if (q.open) and.push({ status: { in: [...OPEN] } });
    if (q.supplierId) and.push({ supplierId: q.supplierId });
    if (q.purchaseOrderId) and.push({ purchaseOrderId: q.purchaseOrderId });
    if (q.from || q.to) and.push({ billDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } });
    if (q.q) and.push({ OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { supplierInvoiceNumber: { contains: q.q, mode: 'insensitive' } }, { supplier: { name: { contains: q.q, mode: 'insensitive' } } }] });
    const where: Prisma.BillWhereInput = { AND: and };
    const [items, total] = await Promise.all([
      db.bill.findMany({ where, orderBy: parseSort(q.sort, ['number', 'billDate', 'dueDate', 'total', 'balanceDue'] as const, [{ billDate: 'desc' }, { createdAt: 'desc' }]), include: { supplier: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.bill.count({ where }),
    ]);
    return paged(out(items.map((b) => this.decorate(b))), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const bill = await db.bill.findFirst({
      where: { id },
      include: {
        lines: { orderBy: { position: 'asc' }, include: { account: { select: { id: true, code: true, name: true } }, product: { select: { id: true, sku: true, name: true, trackInventory: true } } } },
        supplier: { select: { id: true, name: true, email: true, code: true, paymentTermsDays: true } },
        purchaseOrder: { select: { id: true, number: true, status: true } },
        allocations: { orderBy: { createdAt: 'asc' }, include: { payment: { select: { id: true, number: true, method: true, paymentDate: true, status: true, reference: true } } } },
      },
    });
    if (!bill) throw notFound('Bill');
    const journal = bill.journalEntryId ? await db.journalEntry.findFirst({ where: { id: bill.journalEntryId }, select: { id: true, entryNumber: true } }) : null;
    return out({ ...this.decorate(bill), allocations: bill.allocations.map((a) => ({ ...a, payment: { ...a.payment, paymentDate: dayOf(a.payment.paymentDate) } })), journalEntry: journal, canReceiveStock: !bill.purchaseOrderId });
  }

  /** Payables aging by supplier: not yet due, 1-30, 31-60, 61-90 and 90+ days overdue (open balances only). */
  async aging(ctx: AuthContext, q: z.infer<typeof agingQuery>) {
    const asOf = q.asOf ?? todayStr();
    const rows = await this.prisma.$queryRaw<{ supplierId: string; name: string; current: Prisma.Decimal; d1: Prisma.Decimal; d31: Prisma.Decimal; d61: Prisma.Decimal; d90: Prisma.Decimal; total: Prisma.Decimal; bills: bigint }[]>(Prisma.sql`
      SELECT b."supplierId", c."name",
        COALESCE(SUM(CASE WHEN (${asOf}::date - b."dueDate") <= 0 THEN b."balanceDue" END), 0) AS current,
        COALESCE(SUM(CASE WHEN (${asOf}::date - b."dueDate") BETWEEN 1 AND 30 THEN b."balanceDue" END), 0) AS d1,
        COALESCE(SUM(CASE WHEN (${asOf}::date - b."dueDate") BETWEEN 31 AND 60 THEN b."balanceDue" END), 0) AS d31,
        COALESCE(SUM(CASE WHEN (${asOf}::date - b."dueDate") BETWEEN 61 AND 90 THEN b."balanceDue" END), 0) AS d61,
        COALESCE(SUM(CASE WHEN (${asOf}::date - b."dueDate") > 90 THEN b."balanceDue" END), 0) AS d90,
        SUM(b."balanceDue") AS total, COUNT(*) AS bills
      FROM "Bill" b JOIN "Contact" c ON c."id" = b."supplierId"
      WHERE b."organizationId" = ${ctx.orgId} AND b."status" IN ('OPEN', 'PARTIALLY_PAID', 'OVERDUE') AND b."balanceDue" > 0 AND b."billDate" <= ${asOf}::date
      GROUP BY b."supplierId", c."name" ORDER BY SUM(b."balanceDue") DESC, c."name"`);
    const suppliers = rows.map((r) => ({ supplierId: r.supplierId, name: r.name, current: D(r.current), days1to30: D(r.d1), days31to60: D(r.d31), days61to90: D(r.d61), days90plus: D(r.d90), total: D(r.total), bills: Number(r.bills) }));
    const sumOf = (k: 'current' | 'days1to30' | 'days31to60' | 'days61to90' | 'days90plus' | 'total') => suppliers.reduce<Dec>((s, r) => s.plus(r[k]), ZERO);
    const org = await this.prisma.tenant(ctx.orgId).organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    return out({ asOf, currency: org.baseCurrencyCode, totals: { current: sumOf('current'), days1to30: sumOf('days1to30'), days31to60: sumOf('days31to60'), days61to90: sumOf('days61to90'), days90plus: sumOf('days90plus'), total: sumOf('total') }, suppliers });
  }

  // ------------------------------------------------------------------ create / update

  async createInTx(tx: Db, ctx: AuthContext, b: z.infer<typeof billCreate>, opts: { prepared?: PreparedBillLine[] } = {}) {
    const supplier = await loadSupplier(tx, b.supplierId);
    const org = await assertBaseCurrency(tx, ctx.orgId, supplier.currencyCode);
    if (b.purchaseOrderId) {
      const po = await tx.purchaseOrder.findFirst({ where: { id: b.purchaseOrderId }, select: { supplierId: true, status: true } });
      if (!po) throw badRequest('PO_NOT_FOUND', 'Purchase order not found');
      if (po.supplierId !== supplier.id) throw badRequest('PO_SUPPLIER_MISMATCH', 'The purchase order belongs to a different supplier');
      if (!BILLABLE_PO.includes(po.status)) throw conflict('PO_NOT_BILLABLE', 'Approve or send the purchase order before billing it');
    }
    await this.assertUniqueSupplierInvoice(tx, supplier.id, b.supplierInvoiceNumber);
    const billDate = toDate(b.billDate ?? todayStr());
    const dueDate = b.dueDate ? toDate(b.dueDate) : addDays(billDate, supplier.paymentTermsDays ?? org.defaultPaymentTermsDays);
    if (dueDate < billDate) throw badRequest('INVALID_DUE_DATE', 'The due date cannot be before the bill date');
    const lines = opts.prepared ?? (await prepareBillLines(tx, ctx.orgId, b.lines));
    const totals = sumLines(lines);
    const base = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    const created = await tx.bill.create({
      data: {
        number: `DRAFT-${randomUUID().replace(/-/g, '').slice(0, 14)}`, supplierInvoiceNumber: b.supplierInvoiceNumber?.trim() || null, supplierId: supplier.id, purchaseOrderId: b.purchaseOrderId ?? null, status: 'DRAFT',
        billDate, dueDate, currencyCode: base.baseCurrencyCode, subtotal: totals.subtotal, taxTotal: totals.taxTotal, total: totals.total, balanceDue: totals.total, notes: b.notes ?? null, createdById: ctx.userId,
        lines: { create: this.rowsOf(lines) },
      } as never,
      select: { id: true },
    });
    if (b.purchaseOrderId) await syncPoBilledStatus(tx, b.purchaseOrderId);
    return created.id;
  }

  async create(ctx: AuthContext, b: z.infer<typeof billCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction((tx) => this.createInTx(tx, ctx, b));
    return b.post ? this.post(ctx, id, { warehouseId: b.warehouseId }) : this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof billPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status !== 'DRAFT') throw conflict('BILL_NOT_DRAFT', 'Only draft bills can be edited. Void the bill and enter a new one instead.');
      const cur = await tx.bill.findUniqueOrThrow({ where: { id } });
      const data: Prisma.BillUncheckedUpdateInput = {};
      let supplierId = cur.supplierId;
      if (b.supplierId && b.supplierId !== cur.supplierId) {
        if (cur.purchaseOrderId) throw badRequest('PO_SUPPLIER_MISMATCH', 'The supplier of a bill created from a purchase order cannot change');
        const s = await loadSupplier(tx, b.supplierId);
        await assertBaseCurrency(tx, ctx.orgId, s.currencyCode);
        supplierId = s.id;
        data.supplierId = s.id;
      }
      if (b.supplierInvoiceNumber !== undefined) data.supplierInvoiceNumber = b.supplierInvoiceNumber?.trim() || null;
      await this.assertUniqueSupplierInvoice(tx, supplierId, b.supplierInvoiceNumber !== undefined ? b.supplierInvoiceNumber : cur.supplierInvoiceNumber, id);
      const billDate = b.billDate ? toDate(b.billDate) : cur.billDate;
      const dueDate = b.dueDate ? toDate(b.dueDate) : cur.dueDate;
      if (dueDate < billDate) throw badRequest('INVALID_DUE_DATE', 'The due date cannot be before the bill date');
      if (b.billDate) data.billDate = billDate;
      if (b.dueDate) data.dueDate = dueDate;
      if (b.notes !== undefined) data.notes = b.notes;
      if (b.lines) {
        const lines = await prepareBillLines(tx, ctx.orgId, b.lines);
        const totals = sumLines(lines);
        Object.assign(data, { subtotal: totals.subtotal, taxTotal: totals.taxTotal, total: totals.total, balanceDue: totals.total });
        await tx.billLine.deleteMany({ where: { billId: id } });
        await tx.billLine.createMany({ data: this.rowsOf(lines).map((r) => ({ ...r, billId: id })) as never });
      }
      await tx.bill.update({ where: { id }, data });
      await syncPoBilledStatus(tx, cur.purchaseOrderId);
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status !== 'DRAFT') throw conflict('BILL_NOT_DRAFT', 'Only draft bills can be deleted. Void a posted bill instead.');
      await tx.bill.delete({ where: { id } });
      await syncPoBilledStatus(tx, locked.purchaseOrderId);
    });
  }

  // ------------------------------------------------------------------ post (draft -> open)

  /**
   * Posts a draft: gap-free number, Dr inventory / expense accounts and Dr input tax, Cr Accounts Payable
   * (one balanced entry through the ledger engine, idempotent by postingKey). Bills that are not tied to a
   * purchase order also receive their tracked-product lines into stock (the PO path receives through goods receipts).
   */
  async post(ctx: AuthContext, id: string, b: z.infer<typeof billPostBody> = {}) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status !== 'DRAFT') throw conflict('BILL_NOT_DRAFT', 'This bill has already been posted');
      const bill = await tx.bill.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: 'asc' }, include: { product: { select: { id: true, trackInventory: true } } } } } });
      if (D(bill.total).lessThanOrEqualTo(0)) throw unprocessable('ZERO_TOTAL', 'A bill must have a total greater than zero');
      await this.assertUniqueSupplierInvoice(tx, bill.supplierId, bill.supplierInvoiceNumber, id);
      await assertBaseCurrency(tx, ctx.orgId, bill.currencyCode);
      const number = await this.numbering.next(tx as never, ctx.orgId, 'BILL', bill.billDate);

      const taxIds = [...new Set(bill.lines.map((l) => l.taxRateId).filter((x): x is string => !!x))];
      const taxes = taxIds.length ? await tx.taxRate.findMany({ where: { id: { in: taxIds } }, select: { id: true, accountId: true, account: { select: { type: true } } } }) : [];
      const taxAccount = new Map(taxes.map((t) => [t.id, t.accountId && t.account?.type === 'ASSET' ? t.accountId : 'TAX_RECEIVABLE']));

      const debits = new Map<string, Dec>();
      const add = (account: string, v: Dec) => debits.set(account, (debits.get(account) ?? ZERO).plus(v));
      for (const l of bill.lines) {
        add(l.accountId, D(l.lineSubtotal));
        if (!D(l.lineTax).isZero()) add(l.taxRateId ? (taxAccount.get(l.taxRateId) ?? 'TAX_RECEIVABLE') : 'TAX_RECEIVABLE', D(l.lineTax));
      }
      const lines: PostLine[] = [...debits].filter(([, v]) => !v.isZero()).map(([account, debit]) => ({ account, debit, description: `Bill ${number}` }));
      lines.push({ account: 'ACCOUNTS_PAYABLE', credit: bill.total, contactId: bill.supplierId, description: `Bill ${number}` });
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: bill.billDate, memo: `Bill ${number}${bill.supplierInvoiceNumber ? ` (supplier invoice ${bill.supplierInvoiceNumber})` : ''}`, sourceType: 'BILL', sourceId: id, postingKey: `BILL:${id}:POST`, createdById: ctx.userId, lines });

      const tracked = bill.purchaseOrderId ? [] : bill.lines.filter((l) => l.product?.trackInventory && l.productId);
      if (tracked.length) {
        const warehouse = b.warehouseId ? await loadActiveWarehouse(tx, b.warehouseId) : await defaultWarehouse(tx);
        if (!warehouse) throw unprocessable('NO_DEFAULT_WAREHOUSE', 'Choose a warehouse to receive the stock of this bill into');
        for (const l of [...tracked].sort((a, c) => a.productId!.localeCompare(c.productId!))) {
          await this.stock.adjust(asStockTx(tx), {
            organizationId: ctx.orgId, productId: l.productId!, warehouseId: warehouse.id, type: 'PURCHASE_RECEIPT', quantityDelta: l.quantity, unitCost: r4(D(l.lineSubtotal).dividedBy(l.quantity)),
            referenceType: 'Bill', referenceId: id, reason: `Bill ${number}`, journalEntryId: entry.id, createdById: ctx.userId, movedAt: bill.billDate,
          });
        }
      }
      await tx.bill.update({ where: { id }, data: { number, status: 'OPEN', journalEntryId: entry.id, balanceDue: bill.total, amountPaid: 0 } });
      await syncPoBilledStatus(tx, bill.purchaseOrderId);
    }, { maxWait: 15_000, timeout: 30_000 });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ void (by reversal)

  async void(ctx: AuthContext, id: string, reason: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const locked = await this.lock(tx, ctx.orgId, id);
      if (locked.status === 'VOID') throw conflict('BILL_VOID', 'This bill is already void');
      const note = `[Voided ${todayStr()}: ${reason}]`;
      if (locked.status === 'DRAFT') {
        const draft = await tx.bill.findUniqueOrThrow({ where: { id }, select: { notes: true } });
        await tx.bill.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), balanceDue: 0, notes: draft.notes ? `${draft.notes}\n${note}` : note } });
        await syncPoBilledStatus(tx, locked.purchaseOrderId);
        return;
      }
      if (!D(locked.amountPaid).isZero()) throw conflict('BILL_HAS_PAYMENTS', 'This bill has payments. Void its payments first, then void the bill.');
      if (locked.journalEntryId) await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: locked.journalEntryId, date: toDate(todayStr()), reason: `Bill ${locked.number} voided: ${reason}`, createdById: ctx.userId });
      // Take back the stock this bill received (PO-less bills only).
      const received = await tx.stockMovement.findMany({ where: { referenceType: 'Bill', referenceId: id, type: 'PURCHASE_RECEIPT' }, orderBy: { productId: 'asc' } });
      for (const m of received) {
        try {
          await this.stock.adjust(asStockTx(tx), { organizationId: ctx.orgId, productId: m.productId, warehouseId: m.warehouseId, type: 'PURCHASE_RETURN', quantityDelta: D(m.quantity).negated(), referenceType: 'Bill', referenceId: id, reason: `Void ${locked.number}`, createdById: ctx.userId });
        } catch (e) {
          if (e instanceof DomainError && e.code === 'INSUFFICIENT_STOCK') throw conflict('BILL_STOCK_CONSUMED', 'The stock received with this bill has already been sold or moved, so the bill cannot be voided. Adjust the stock first.', { productId: m.productId });
          throw e;
        }
      }
      const cur = await tx.bill.findUniqueOrThrow({ where: { id }, select: { notes: true } });
      await tx.bill.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), balanceDue: 0, notes: cur.notes ? `${cur.notes}\n${note}` : note } });
      await syncPoBilledStatus(tx, locked.purchaseOrderId);
    }, { maxWait: 15_000, timeout: 30_000 });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ purchase order -> bill

  /** Creates a draft bill for what is still unbilled on a purchase order (received quantities, or ordered when nothing was received yet). */
  async fromPurchaseOrder(ctx: AuthContext, poId: string, b: z.infer<typeof convertBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      const po = await raw(tx).$queryRaw<{ id: string; status: string; supplierId: string; reference: string | null }[]>`SELECT "id", "status"::text AS status, "supplierId", "reference" FROM "PurchaseOrder" WHERE "id" = ${poId} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
      const order = po[0];
      if (!order) throw notFound('Purchase order');
      if (!BILLABLE_PO.includes(order.status) || order.status === 'CLOSED') throw conflict('PO_NOT_BILLABLE', order.status === 'DRAFT' ? 'Approve or send the purchase order before billing it' : `A ${order.status.toLowerCase().replace('_', ' ')} purchase order cannot be billed`);
      const anyReceived = (await tx.purchaseOrderLine.count({ where: { purchaseOrderId: poId, receivedQuantity: { gt: 0 } } })) > 0;
      const basis = b.basis === 'ORDERED' ? 'ORDERED' : b.basis === 'RECEIVED' ? 'RECEIVED' : anyReceived ? 'RECEIVED' : 'ORDERED';
      const state = (await billingState(tx, poId, basis)).filter((l) => l.billable.greaterThan(0));
      if (!state.length) throw conflict('NOTHING_TO_BILL', basis === 'RECEIVED' ? 'Nothing received is left to bill. Receive more goods first.' : 'Everything on this purchase order is already billed');
      const input: z.infer<typeof billCreate> = {
        supplierId: order.supplierId, purchaseOrderId: poId, billDate: b.billDate, dueDate: b.dueDate, supplierInvoiceNumber: b.supplierInvoiceNumber, notes: order.reference ? `Purchase order reference: ${order.reference}` : undefined,
        lines: state.map((l) => ({ productId: l.productId, description: l.description, quantity: l.billable.toFixed(4), unitCost: l.unitCost.toFixed(4), taxRateId: l.taxRateId })),
      };
      return this.createInTx(tx, ctx, input);
    });
    return this.get(ctx, id);
  }

  /** Whether the caller may see payment data on the bill (used by the controller for conditional sections). */
  canPay(ctx: AuthContext) {
    return allowed(ctx, 'bill:pay');
  }
}
