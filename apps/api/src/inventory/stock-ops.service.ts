import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { paged, skipTake, todayStr, toDate } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import type { adjustmentBody, levelsQuery, lowStockQuery, movementsQuery, openingBody, transferBody } from './inventory.schemas.js';
import { ProductsService } from './products.service.js';
import { asStockTx, linkStockJournal, lockStockLevels, StockService } from './stock.service.js';
import { out } from './shared.js';

const DAY = 86_400_000;

@Injectable()
export class StockOpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly ledger: LedgerService,
    private readonly products: ProductsService,
  ) {}

  // ------------------------------------------------------------------ reads

  async levels(ctx: AuthContext, q: z.infer<typeof levelsQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const productWhere: Prisma.ProductWhereInput = { deletedAt: null, ...(q.categoryId ? { categoryId: q.categoryId } : {}) };
    if (q.lowOnly) productWhere.id = { in: await this.products.lowStockIds(ctx.orgId) };
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      productWhere.OR = [{ name: contains }, { sku: contains }, { barcode: contains }];
    }
    const where: Prisma.StockLevelWhereInput = {
      product: productWhere,
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.productId ? { productId: q.productId } : {}),
      ...(q.hideZero ? { quantity: { not: 0 } } : {}),
    };
    const [rows, total] = await Promise.all([
      db.stockLevel.findMany({
        where,
        orderBy: [{ product: { name: 'asc' } }, { warehouse: { name: 'asc' } }, { id: 'asc' }],
        include: { product: { select: { id: true, sku: true, name: true, unit: true, reorderLevel: true, trackInventory: true } }, warehouse: { select: { id: true, name: true, code: true } } },
        ...skipTake(q),
      }),
      db.stockLevel.count({ where }),
    ]);
    return paged(
      out(rows.map((l) => ({ id: l.id, product: l.product, warehouse: l.warehouse, quantity: l.quantity, averageCost: l.averageCost, value: r4(D(l.quantity).times(l.averageCost)), updatedAt: l.updatedAt }))),
      total,
      q,
    );
  }

  async summary(ctx: AuthContext) {
    const orgId = ctx.orgId;
    const [byWarehouse, lowIds, tracked] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; name: string; code: string; units: Prisma.Decimal; value: Prisma.Decimal; products: bigint }[]>(Prisma.sql`
        SELECT w."id", w."name", w."code", COALESCE(SUM(l."quantity"), 0) AS units, COALESCE(SUM(ROUND(l."quantity" * l."averageCost", 4)), 0) AS value, COUNT(*) FILTER (WHERE l."quantity" <> 0) AS products
        FROM "Warehouse" w LEFT JOIN "StockLevel" l ON l."warehouseId" = w."id" LEFT JOIN "Product" p ON p."id" = l."productId" AND p."deletedAt" IS NULL
        WHERE w."organizationId" = ${orgId} AND (l."id" IS NULL OR p."id" IS NOT NULL) GROUP BY w."id", w."name", w."code" ORDER BY w."name"`),
      this.products.lowStockIds(orgId),
      this.prisma.tenant(orgId).product.count({ where: { deletedAt: null, trackInventory: true } }),
    ]);
    const warehouses = byWarehouse.map((w) => ({ id: w.id, name: w.name, code: w.code, units: D(w.units), value: D(w.value), products: Number(w.products) }));
    return out({
      totalValue: warehouses.reduce<Dec>((s, w) => s.plus(w.value), ZERO),
      totalUnits: warehouses.reduce<Dec>((s, w) => s.plus(w.units), ZERO),
      trackedProducts: tracked,
      lowStockCount: lowIds.length,
      warehouses,
    });
  }

  async movements(ctx: AuthContext, q: z.infer<typeof movementsQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.StockMovementWhereInput = {
      ...(q.productId ? { productId: q.productId } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.referenceType ? { referenceType: q.referenceType } : {}),
      ...(q.referenceId ? { referenceId: q.referenceId } : {}),
      ...(q.from || q.to ? { movedAt: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lt: new Date(toDate(q.to).getTime() + DAY) } : {}) } } : {}),
      ...(q.q ? { OR: [{ product: { name: { contains: q.q, mode: 'insensitive' } } }, { product: { sku: { contains: q.q, mode: 'insensitive' } } }, { reason: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.stockMovement.findMany({ where, orderBy: [{ movedAt: 'desc' }, { id: 'desc' }], include: { product: { select: { id: true, sku: true, name: true, unit: true } }, warehouse: { select: { id: true, name: true, code: true } } }, ...skipTake(q) }),
      db.stockMovement.count({ where }),
    ]);
    return paged(out(items), total, q);
  }

  async lowStock(ctx: AuthContext, q: z.infer<typeof lowStockQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const ids = await this.products.lowStockIds(ctx.orgId);
    const where: Prisma.ProductWhereInput = {
      id: { in: ids },
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([db.product.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, sku: true, name: true, unit: true, reorderLevel: true, reorderQuantity: true, costPrice: true }, ...skipTake(q) }), db.product.count({ where })]);
    const sums = items.length ? await db.stockLevel.groupBy({ by: ['productId'], where: { productId: { in: items.map((i) => i.id) } }, _sum: { quantity: true } }) : [];
    const onHand = new Map(sums.map((s) => [s.productId, D(s._sum.quantity ?? 0)]));
    return paged(
      out(items.map((p) => {
        const qty = onHand.get(p.id) ?? ZERO;
        const shortfall = Prisma.Decimal.max(ZERO, D(p.reorderLevel ?? 0).minus(qty));
        return { ...p, onHand: qty, shortfall, suggestedOrderQuantity: p.reorderQuantity && D(p.reorderQuantity).greaterThan(0) ? D(p.reorderQuantity) : shortfall };
      })),
      total,
      q,
    );
  }

  // ------------------------------------------------------------------ writes (one transaction each, all through StockService.adjust)

  private async lockKey(tx: TenantTx, orgId: string, key: string) {
    await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-op:${orgId}:${key}`}))`;
  }

  private async activeWarehouse(tx: TenantTx, id: string, label = 'Warehouse') {
    const w = await tx.warehouse.findFirst({ where: { id } });
    if (!w) throw notFound(label);
    if (!w.isActive) throw conflict('WAREHOUSE_INACTIVE', `${label} "${w.name}" is inactive`);
    return w;
  }

  private async trackedProducts(tx: TenantTx, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_ITEM', 'A product can appear only once per document');
    const rows = await tx.product.findMany({ where: { id: { in: ids }, deletedAt: null } });
    if (rows.length !== ids.length) throw badRequest('PRODUCT_NOT_FOUND', 'One or more products do not exist');
    const untracked = rows.find((p) => !p.trackInventory);
    if (untracked) throw badRequest('PRODUCT_NOT_TRACKED', `"${untracked.name}" does not track inventory`);
    return new Map(rows.map((p) => [p.id, p]));
  }

  private movedAt(date: string | undefined) {
    return date && date !== todayStr() ? new Date(`${date}T12:00:00.000Z`) : new Date();
  }

  /** Posts the inventory valuation of already-written movements: Dr/Cr inventory against the counter-account. */
  private async postValuation(tx: TenantTx, ctx: AuthContext, opts: { kind: string; date: Date; memo: string; sourceId: string; counter: string; movements: { id: string; productId: string; quantity: Prisma.Decimal; totalCost: Prisma.Decimal }[]; products: Map<string, { inventoryAccountId: string | null }> }) {
    const net = new Map<string, Dec>(); // positive = debit
    let counterNet = ZERO;
    for (const m of opts.movements) {
      const account = opts.products.get(m.productId)?.inventoryAccountId ?? 'INVENTORY';
      const value = D(m.totalCost);
      const signed = D(m.quantity).isNegative() ? value.negated() : value;
      net.set(account, (net.get(account) ?? ZERO).plus(signed));
      counterNet = counterNet.minus(signed);
    }
    const lines: PostLine[] = [];
    for (const [account, v] of net) if (!v.isZero()) lines.push(v.isPositive() ? { account, debit: v, description: opts.memo } : { account, credit: v.negated(), description: opts.memo });
    if (!counterNet.isZero()) lines.push(counterNet.isPositive() ? { account: opts.counter, debit: counterNet, description: opts.memo } : { account: opts.counter, credit: counterNet.negated(), description: opts.memo });
    if (lines.length < 2) return null; // zero-value movement: nothing to value
    const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: opts.date, memo: opts.memo, sourceType: 'STOCK', sourceId: opts.sourceId, postingKey: `STOCK:${opts.kind}:${opts.sourceId}:POST`, createdById: ctx.userId, lines });
    await linkStockJournal(tx as never, ctx.orgId, opts.movements.map((m) => m.id), entry.id);
    return entry.id;
  }

  private async replay(tx: TenantTx, referenceType: string, referenceId: string) {
    const existing = await tx.stockMovement.findMany({ where: { referenceType, referenceId }, orderBy: [{ movedAt: 'asc' }, { id: 'asc' }] });
    if (!existing.length) return null;
    return { batchId: referenceId, replayed: true, journalEntryId: existing.find((m) => m.journalEntryId)?.journalEntryId ?? null, movements: out(existing) };
  }

  /** Manual adjustment: IN (found / correction), OUT (correction) or DAMAGE (write-off), valued into the ledger. */
  async adjust(ctx: AuthContext, b: z.infer<typeof adjustmentBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const batchId = b.idempotencyKey ?? randomUUID();
    const type = b.direction === 'IN' ? 'ADJUSTMENT_IN' : b.direction === 'OUT' ? 'ADJUSTMENT_OUT' : 'DAMAGE';
    return db.$transaction(async (tx) => {
      await this.lockKey(tx, ctx.orgId, batchId);
      const again = await this.replay(tx, 'StockAdjustment', batchId);
      if (again) return again;
      await this.activeWarehouse(tx, b.warehouseId);
      const products = await this.trackedProducts(tx, b.items.map((i) => i.productId));
      const movements = [];
      for (const item of [...b.items].sort((a, c) => a.productId.localeCompare(c.productId))) {
        const sign = b.direction === 'IN' ? 1 : -1;
        movements.push(
          await this.stock.adjust(asStockTx(tx), {
            organizationId: ctx.orgId, productId: item.productId, warehouseId: b.warehouseId, type,
            quantityDelta: D(item.quantity).times(sign), unitCost: b.direction === 'IN' ? item.unitCost : undefined,
            referenceType: 'StockAdjustment', referenceId: batchId, reason: b.reason, createdById: ctx.userId, movedAt: this.movedAt(b.date),
          }),
        );
      }
      const journalEntryId = await this.postValuation(tx, ctx, { kind: 'ADJ', date: toDate(b.date ?? todayStr()), memo: `Stock ${b.direction === 'DAMAGE' ? 'damage' : 'adjustment'}: ${b.reason}`, sourceId: batchId, counter: b.counterAccountId ?? 'UNCATEGORIZED_EXPENSE', movements, products });
      return { batchId, replayed: false, journalEntryId, movements: out(movements.map((m) => ({ ...m, journalEntryId }))) };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /** Opening stock for products that have no movements yet in the warehouse. Dr Inventory / Cr Opening Balance Equity. */
  async opening(ctx: AuthContext, b: z.infer<typeof openingBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const batchId = b.idempotencyKey ?? randomUUID();
    return db.$transaction(async (tx) => {
      await this.lockKey(tx, ctx.orgId, batchId);
      const again = await this.replay(tx, 'StockOpening', batchId);
      if (again) return again;
      await this.activeWarehouse(tx, b.warehouseId);
      const products = await this.trackedProducts(tx, b.items.map((i) => i.productId));
      // Serialise concurrent openings of the same product/warehouse (different idempotency keys): lock the level rows, in product order, before the "no prior movement" check.
      for (const item of [...b.items].sort((a, c) => a.productId.localeCompare(c.productId))) await lockStockLevels(tx as never, ctx.orgId, item.productId, [b.warehouseId]);
      const prior = await tx.stockMovement.findFirst({ where: { warehouseId: b.warehouseId, productId: { in: b.items.map((i) => i.productId) } }, select: { productId: true } });
      if (prior) throw conflict('OPENING_NOT_ALLOWED', `"${products.get(prior.productId)?.name}" already has stock movements in this warehouse. Use an adjustment instead.`, { productId: prior.productId });
      const movements = [];
      for (const item of [...b.items].sort((a, c) => a.productId.localeCompare(c.productId))) {
        movements.push(
          await this.stock.adjust(asStockTx(tx), {
            organizationId: ctx.orgId, productId: item.productId, warehouseId: b.warehouseId, type: 'OPENING', quantityDelta: item.quantity, unitCost: item.unitCost,
            referenceType: 'StockOpening', referenceId: batchId, reason: 'Opening stock', createdById: ctx.userId, movedAt: this.movedAt(b.date),
          }),
        );
      }
      const journalEntryId = await this.postValuation(tx, ctx, { kind: 'OPEN', date: toDate(b.date ?? todayStr()), memo: 'Opening stock', sourceId: batchId, counter: b.counterAccountId ?? 'OPENING_BALANCE_EQUITY', movements, products });
      return { batchId, replayed: false, journalEntryId, movements: out(movements.map((m) => ({ ...m, journalEntryId }))) };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /** Warehouse-to-warehouse transfer: a TRANSFER_OUT / TRANSFER_IN pair per product sharing one transferGroupId. Atomic; no ledger effect. */
  async transfer(ctx: AuthContext, b: z.infer<typeof transferBody>) {
    if (b.fromWarehouseId === b.toWarehouseId) throw badRequest('SAME_WAREHOUSE', 'Choose two different warehouses');
    const db = this.prisma.tenant(ctx.orgId);
    const groupId = b.idempotencyKey ?? randomUUID();
    return db.$transaction(async (tx) => {
      await this.lockKey(tx, ctx.orgId, groupId);
      const done = await tx.stockMovement.findMany({ where: { transferGroupId: groupId }, orderBy: [{ movedAt: 'asc' }, { id: 'asc' }] });
      if (done.length) return { transferGroupId: groupId, replayed: true, movements: out(done) };
      await this.activeWarehouse(tx, b.fromWarehouseId, 'Source warehouse');
      await this.activeWarehouse(tx, b.toWarehouseId, 'Destination warehouse');
      await this.trackedProducts(tx, b.items.map((i) => i.productId));
      const movements = [];
      for (const item of [...b.items].sort((a, c) => a.productId.localeCompare(c.productId))) {
        await lockStockLevels(tx as never, ctx.orgId, item.productId, [b.fromWarehouseId, b.toWarehouseId]);
        const base = { organizationId: ctx.orgId, productId: item.productId, referenceType: 'StockTransfer', referenceId: groupId, transferGroupId: groupId, reason: b.note, createdById: ctx.userId };
        const outMove = await this.stock.adjust(asStockTx(tx), { ...base, warehouseId: b.fromWarehouseId, type: 'TRANSFER_OUT', quantityDelta: D(item.quantity).negated() });
        const inMove = await this.stock.adjust(asStockTx(tx), { ...base, warehouseId: b.toWarehouseId, type: 'TRANSFER_IN', quantityDelta: item.quantity, unitCost: outMove.unitCost });
        movements.push(outMove, inMove);
      }
      return { transferGroupId: groupId, replayed: false, movements: out(movements) };
    }, { maxWait: 15_000, timeout: 30_000 });
  }
}
