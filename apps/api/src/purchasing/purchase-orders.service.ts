import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, ZERO } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { asStockTx, StockService } from '../inventory/stock.service.js';
import { allowed, dayOf, out, parseSort } from '../inventory/shared.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertBaseCurrency, defaultWarehouse, loadActiveWarehouse, loadSupplier, preparePoLines, raw, sumLines, syncPoBilledStatus, type Db } from './helpers.js';
import type { poCreate, poListQuery, poPatch, receiveBody, sendBody } from './purchasing.schemas.js';

const RECEIVABLE = ['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'];

@Injectable()
export class PurchaseOrdersService {
  private readonly logger = new Logger('PurchaseOrders');

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly stock: StockService,
    private readonly mail: MailService,
  ) {}

  /** Row-locks the PO for the rest of the transaction so approve / receive / cancel / bill serialize. */
  async lock(tx: Db, orgId: string, id: string) {
    const rows = await raw(tx).$queryRaw<{ id: string; status: string; number: string; supplierId: string; warehouseId: string | null }[]>`
      SELECT "id", "status"::text AS status, "number", "supplierId", "warehouseId" FROM "PurchaseOrder" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`;
    if (!rows[0]) throw notFound('Purchase order');
    return rows[0];
  }

  private lineRows(lines: Awaited<ReturnType<typeof preparePoLines>>) {
    return lines.map((l, i) => ({ position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unitCost: l.unitCost, discountPercent: ZERO, taxRateId: l.taxRateId, taxPercent: l.taxPercent, lineSubtotal: l.lineSubtotal, lineTax: l.lineTax, lineTotal: l.lineTotal }));
  }

  // ------------------------------------------------------------------ reads

  async list(ctx: AuthContext, q: z.infer<typeof poListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PurchaseOrderWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.from || q.to ? { orderDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }, { supplier: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.purchaseOrder.findMany({ where, orderBy: parseSort(q.sort, ['number', 'orderDate', 'total', 'status'] as const, [{ orderDate: 'desc' }, { number: 'desc' }]), include: { supplier: { select: { id: true, name: true } }, _count: { select: { lines: true } } }, ...skipTake(q) }),
      db.purchaseOrder.count({ where }),
    ]);
    return paged(out(items.map(({ _count, ...po }) => ({ ...po, orderDate: dayOf(po.orderDate), expectedDate: dayOf(po.expectedDate), lineCount: _count.lines }))), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const po = await db.purchaseOrder.findFirst({
      where: { id },
      include: {
        lines: { orderBy: { position: 'asc' }, include: { product: { select: { id: true, sku: true, name: true, unit: true, trackInventory: true } } } },
        supplier: { select: { id: true, name: true, email: true, code: true, phone: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        bills: allowed(ctx, 'bill:read') ? { select: { id: true, number: true, status: true, billDate: true, dueDate: true, total: true, balanceDue: true }, orderBy: { createdAt: 'asc' } } : false,
      },
    });
    if (!po) throw notFound('Purchase order');
    const logs = await db.activityLog.findMany({ where: { action: 'purchase_order.receipt', entityType: 'PurchaseOrder', entityId: id }, orderBy: { createdAt: 'asc' } });
    const receipts = logs.map((l) => ({ at: l.createdAt, userId: l.userId, ...((l.changes ?? {}) as Record<string, unknown>) }));
    const bills = ('bills' in po && Array.isArray(po.bills) ? po.bills : []).map((b) => ({ ...b, billDate: dayOf(b.billDate), dueDate: dayOf(b.dueDate) }));
    return out({ ...po, orderDate: dayOf(po.orderDate), expectedDate: dayOf(po.expectedDate), bills, receipts });
  }

  /** Supplier / warehouse / tax / account pickers for the PO and bill forms (needs only PO or bill read access). */
  async lookups(ctx: AuthContext, withBanks: boolean) {
    const db = this.prisma.tenant(ctx.orgId);
    const [org, suppliers, taxRates, warehouses, accounts, banks] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true, defaultPaymentTermsDays: true } }),
      db.contact.findMany({ where: { isSupplier: true, deletedAt: null, status: { not: 'BLOCKED' } }, orderBy: { name: 'asc' }, take: 500, select: { id: true, name: true, code: true, email: true, paymentTermsDays: true } }),
      db.taxRate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, ratePercent: true, isDefault: true } }),
      db.warehouse.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, code: true, isDefault: true } }),
      db.account.findMany({ where: { isActive: true, isPostable: true, type: { in: ['EXPENSE', 'ASSET'] } }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, type: true, systemKey: true } }),
      withBanks ? db.bankAccount.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, type: true, currencyCode: true, isDefault: true } }) : [],
    ]);
    return out({ currency: org.baseCurrencyCode, defaultPaymentTermsDays: org.defaultPaymentTermsDays, suppliers, taxRates, warehouses, expenseAccounts: accounts, bankAccounts: banks });
  }

  // ------------------------------------------------------------------ write

  async create(ctx: AuthContext, b: z.infer<typeof poCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      const supplier = await loadSupplier(tx, b.supplierId);
      await assertBaseCurrency(tx, ctx.orgId, supplier.currencyCode);
      if (b.warehouseId) await loadActiveWarehouse(tx, b.warehouseId);
      const lines = await preparePoLines(tx, b.lines);
      const totals = sumLines(lines);
      const orderDate = toDate(b.orderDate ?? todayStr());
      if (b.expectedDate && toDate(b.expectedDate) < orderDate) throw badRequest('INVALID_EXPECTED_DATE', 'The expected date cannot be before the order date');
      const number = await this.numbering.next(tx as never, ctx.orgId, 'PURCHASE_ORDER', orderDate);
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
      const po = await tx.purchaseOrder.create({
        data: {
          number, supplierId: supplier.id, status: 'DRAFT', orderDate, expectedDate: b.expectedDate ? toDate(b.expectedDate) : null, warehouseId: b.warehouseId ?? null, currencyCode: org.baseCurrencyCode,
          reference: b.reference ?? null, notes: b.notes ?? null, subtotal: totals.subtotal, discountTotal: ZERO, taxTotal: totals.taxTotal, total: totals.total, createdById: ctx.userId,
          lines: { create: this.lineRows(lines) },
        } as never,
        select: { id: true },
      });
      return po.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof poPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (po.status !== 'DRAFT') throw conflict('PO_NOT_DRAFT', 'Only draft purchase orders can be edited');
      const cur = await tx.purchaseOrder.findUniqueOrThrow({ where: { id } });
      const data: Prisma.PurchaseOrderUncheckedUpdateInput = {};
      if (b.supplierId && b.supplierId !== cur.supplierId) {
        const s = await loadSupplier(tx, b.supplierId);
        await assertBaseCurrency(tx, ctx.orgId, s.currencyCode);
        data.supplierId = s.id;
      }
      if (b.warehouseId !== undefined) {
        if (b.warehouseId) await loadActiveWarehouse(tx, b.warehouseId);
        data.warehouseId = b.warehouseId;
      }
      const orderDate = b.orderDate ? toDate(b.orderDate) : cur.orderDate;
      if (b.orderDate) data.orderDate = orderDate;
      if (b.expectedDate !== undefined) data.expectedDate = b.expectedDate ? toDate(b.expectedDate) : null;
      const expected = b.expectedDate !== undefined ? (b.expectedDate ? toDate(b.expectedDate) : null) : cur.expectedDate;
      if (expected && expected < orderDate) throw badRequest('INVALID_EXPECTED_DATE', 'The expected date cannot be before the order date');
      if (b.reference !== undefined) data.reference = b.reference;
      if (b.notes !== undefined) data.notes = b.notes;
      if (b.lines) {
        const lines = await preparePoLines(tx, b.lines);
        const totals = sumLines(lines);
        Object.assign(data, { subtotal: totals.subtotal, taxTotal: totals.taxTotal, total: totals.total });
        await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
        await tx.purchaseOrderLine.createMany({ data: this.lineRows(lines).map((r) => ({ ...r, purchaseOrderId: id })) as never });
      }
      await tx.purchaseOrder.update({ where: { id }, data });
    });
    return this.get(ctx, id);
  }

  /** Drafts only: a draft never reached the supplier or the books. Everything else is cancelled or closed. */
  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (po.status !== 'DRAFT') throw conflict('PO_NOT_DRAFT', 'Only draft purchase orders can be deleted. Cancel or close it instead.');
      if (await tx.bill.count({ where: { purchaseOrderId: id } })) throw conflict('PO_HAS_BILLS', 'This purchase order has bills');
      await tx.purchaseOrder.delete({ where: { id } });
    });
  }

  async approve(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (po.status !== 'DRAFT') throw conflict('PO_NOT_DRAFT', `A ${po.status.toLowerCase().replace('_', ' ')} purchase order cannot be approved`);
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'APPROVED', approvedById: ctx.userId ?? null, approvedAt: new Date() } });
    });
    return this.get(ctx, id);
  }

  /** DRAFT/APPROVED -> SENT (sending implies approval); a SENT order can be re-sent. Optionally emails the supplier through the mail queue. */
  async send(ctx: AuthContext, id: string, b: z.infer<typeof sendBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (!['DRAFT', 'APPROVED', 'SENT'].includes(po.status)) throw conflict('PO_NOT_SENDABLE', `A ${po.status.toLowerCase().replace('_', ' ')} purchase order cannot be sent`);
      if (po.status !== 'SENT') await tx.purchaseOrder.update({ where: { id }, data: { status: 'SENT', ...(po.status === 'DRAFT' ? { approvedById: ctx.userId ?? null, approvedAt: new Date() } : {}) } });
    });
    const po = await this.get(ctx, id);
    let emailQueued = false;
    if (b.email !== false && po.supplier.email) {
      try {
        const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, defaultLocale: true } });
        const lines = po.lines.map((l) => `- ${l.description}: ${l.quantity} x ${l.unitCost}`).join('\n');
        await this.mail.enqueue({
          organizationId: ctx.orgId, to: po.supplier.email, templateKey: 'purchase_order.send', locale: org.defaultLocale, entityType: 'PurchaseOrder', entityId: id,
          subject: `Purchase order ${po.number} from ${org.name}`,
          text: `Dear ${po.supplier.name},\n\nPlease find our purchase order ${po.number} (total ${po.total}).\n\n${lines}\n${po.expectedDate ? `\nExpected delivery: ${po.expectedDate}\n` : ''}${b.message ? `\n${b.message}\n` : ''}\nThank you,\n${org.name}`,
          vars: { supplier: { name: po.supplier.name }, org: { name: org.name }, po: { number: po.number, total: po.total, expectedDate: po.expectedDate ?? '' } },
        });
        emailQueued = true;
      } catch (e) {
        this.logger.warn(`PO ${po.number}: supplier e-mail could not be queued: ${(e as Error).message}`);
      }
    }
    return { ...po, emailQueued };
  }

  async cancel(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (!['DRAFT', 'APPROVED', 'SENT'].includes(po.status)) throw conflict('PO_NOT_CANCELLABLE', po.status === 'CANCELLED' ? 'Already cancelled' : 'Goods were already received: close the purchase order instead');
      const received = await tx.purchaseOrderLine.count({ where: { purchaseOrderId: id, receivedQuantity: { gt: 0 } } });
      if (received) throw conflict('PO_HAS_RECEIPTS', 'Goods were already received: close the purchase order instead');
      if (await tx.bill.count({ where: { purchaseOrderId: id, status: { not: 'VOID' } } })) throw conflict('PO_HAS_BILLS', 'Void the bills of this purchase order first');
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
    });
    return this.get(ctx, id);
  }

  /** Closes a purchase order that has received goods (also short: no further receipts are expected). */
  async close(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      if (!['PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED'].includes(po.status)) throw conflict('PO_NOT_CLOSABLE', 'Only orders with received goods can be closed. Cancel an order that was never received.');
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'CLOSED' } });
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ goods receipt

  /**
   * Goods receipt (partial receipts allowed). One transaction: PO row lock, per-line quantity caps,
   * PURCHASE_RECEIPT movements through StockService.adjust at the PO unit cost, receivedQuantity, status.
   * Idempotent per `receiptKey`: a replay returns the original outcome without touching stock.
   * Receipts post no ledger entry; inventory and the payable are recognised when the bill is posted.
   */
  async receive(ctx: AuthContext, id: string, b: z.infer<typeof receiveBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const receiptKey = b.receiptKey ?? randomUUID();
    const replayed = await db.$transaction(async (tx) => {
      const po = await this.lock(tx, ctx.orgId, id);
      const prior = await tx.activityLog.findFirst({ where: { action: 'purchase_order.receipt', entityType: 'PurchaseOrder', entityId: id, changes: { path: ['receiptKey'], equals: receiptKey } }, select: { id: true } });
      if (prior) return true;
      if (!RECEIVABLE.includes(po.status)) throw conflict('PO_NOT_RECEIVABLE', po.status === 'DRAFT' ? 'Approve or send the purchase order before receiving goods' : `A ${po.status.toLowerCase().replace('_', ' ')} purchase order cannot receive goods`);
      if (new Set(b.lines.map((l) => l.lineId)).size !== b.lines.length) throw badRequest('DUPLICATE_LINE', 'A line can appear only once per receipt');

      const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id }, include: { product: { select: { id: true, trackInventory: true, deletedAt: true, name: true } } } });
      const byId = new Map(lines.map((l) => [l.id, l]));
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
      const tolerance = D(Math.max(0, Number(((org.settings ?? {}) as { purchasing?: { overReceiptPercent?: number } }).purchasing?.overReceiptPercent ?? 0) || 0));

      const picked: { line: (typeof lines)[number]; qty: Prisma.Decimal }[] = [];
      for (const r of b.lines) {
        const line = byId.get(r.lineId);
        if (!line) throw badRequest('LINE_NOT_FOUND', 'A receipt line does not belong to this purchase order');
        const qty = D(r.quantity);
        const max = D(line.quantity).times(D(100).plus(tolerance)).dividedBy(100);
        if (D(line.receivedQuantity).plus(qty).greaterThan(max)) {
          throw unprocessable('OVER_RECEIPT', `Cannot receive more than ordered for "${line.description}": ordered ${D(line.quantity).toFixed(4)}, already received ${D(line.receivedQuantity).toFixed(4)}`, { lineId: line.id, ordered: D(line.quantity).toFixed(4), received: D(line.receivedQuantity).toFixed(4), maxAllowed: max.toFixed(4) });
        }
        picked.push({ line, qty });
      }

      const stocked = picked.filter((p) => p.line.product?.trackInventory && !p.line.product.deletedAt);
      let warehouseId = b.warehouseId ?? po.warehouseId ?? undefined;
      if (stocked.length) {
        if (!warehouseId) warehouseId = (await defaultWarehouse(tx))?.id;
        if (!warehouseId) throw unprocessable('NO_DEFAULT_WAREHOUSE', 'Choose a warehouse to receive the goods into');
        await loadActiveWarehouse(tx, warehouseId);
      }
      const movedAt = b.date && b.date !== todayStr() ? new Date(`${b.date}T12:00:00.000Z`) : new Date();
      const moves: { lineId: string; productId: string; quantity: string; unitCost: string }[] = [];
      for (const p of [...stocked].sort((a, c) => a.line.productId!.localeCompare(c.line.productId!))) {
        const m = await this.stock.adjust(asStockTx(tx), {
          organizationId: ctx.orgId, productId: p.line.productId!, warehouseId: warehouseId!, type: 'PURCHASE_RECEIPT', quantityDelta: p.qty, unitCost: p.line.unitCost,
          referenceType: 'PurchaseOrder', referenceId: id, transferGroupId: receiptKey, reason: `Receipt for ${po.number}`, createdById: ctx.userId, movedAt,
        });
        moves.push({ lineId: p.line.id, productId: m.productId, quantity: D(m.quantity).toFixed(4), unitCost: D(m.unitCost).toFixed(4) });
      }
      for (const p of picked) await tx.purchaseOrderLine.update({ where: { id: p.line.id }, data: { receivedQuantity: { increment: p.qty } } });

      const after = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id }, select: { quantity: true, receivedQuantity: true } });
      const complete = after.every((l) => D(l.receivedQuantity).greaterThanOrEqualTo(l.quantity));
      await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });
      if (complete) await syncPoBilledStatus(tx, id);

      await tx.activityLog.create({
        data: {
          userId: ctx.userId ?? null, apiKeyId: ctx.apiKeyId ?? null, action: 'purchase_order.receipt', entityType: 'PurchaseOrder', entityId: id,
          changes: { receiptKey, warehouseId: warehouseId ?? null, date: b.date ?? todayStr(), notes: b.notes ?? null, lines: picked.map((p) => ({ lineId: p.line.id, productId: p.line.productId, description: p.line.description, quantity: p.qty.toFixed(4), unitCost: D(p.line.unitCost).toFixed(4), stocked: !!stocked.find((s) => s.line.id === p.line.id) })), movements: moves } as never,
        } as never,
      });
      return false;
    }, { maxWait: 15_000, timeout: 30_000 });
    return { ...(await this.get(ctx, id)), receiptKey, replayed };
  }
}
