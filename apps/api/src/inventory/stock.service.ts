import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type StockMovementType } from '@prisma/client';
import { notFound, unprocessable } from '../common/errors.js';
import { D, r4, ZERO } from '../common/money.js';

const MAX_AMOUNT = D('1000000000000000');

/** Transaction client (plain or tenant-scoped). Only what the stock engine needs. */
export type StockTx = Pick<Prisma.TransactionClient, 'product' | 'warehouse' | 'stockMovement' | '$queryRaw' | '$executeRaw'>;
export const asStockTx = (tx: unknown): StockTx => tx as StockTx;

export interface StockAdjustInput {
  organizationId: string;
  productId: string;
  warehouseId: string;
  type: StockMovementType;
  /** Signed: positive receives stock, negative issues it. Never zero. */
  quantityDelta: Prisma.Decimal.Value;
  /** Cost per unit for INBOUND movements (purchase receipt, opening, adjustment in). Outbound uses the running average. */
  unitCost?: Prisma.Decimal.Value;
  referenceType?: string;
  referenceId?: string;
  transferGroupId?: string;
  reason?: string;
  journalEntryId?: string;
  createdById?: string;
  movedAt?: Date;
  /** Default false: an issue that would take the warehouse below zero fails with INSUFFICIENT_STOCK. */
  allowNegative?: boolean;
}

/**
 * The only writer of StockLevel / StockMovement. It locks the (product, warehouse) row, keeps a
 * moving-average cost, and appends an immutable movement with the balance after it. Call it
 * inside the transaction of the business document (sale, receipt, adjustment, transfer) so stock and
 * document commit together. It does NOT post to the ledger: callers that value inventory
 * (COGS / inventory asset) post their own entry and pass `journalEntryId`.
 *
 * Contract relied on by POS and invoicing: `adjust` is atomic and race-safe; concurrent
 * issues of the last unit cannot both succeed.
 */
@Injectable()
export class StockService {
  async adjust(tx: StockTx, i: StockAdjustInput) {
    const delta = D(i.quantityDelta);
    if (delta.isZero()) throw unprocessable('ZERO_QUANTITY', 'Stock quantity change must not be zero');

    const [product, warehouse] = await Promise.all([
      tx.product.findFirst({ where: { id: i.productId, organizationId: i.organizationId }, select: { id: true, trackInventory: true, costPrice: true } }),
      tx.warehouse.findFirst({ where: { id: i.warehouseId, organizationId: i.organizationId }, select: { id: true } }),
    ]);
    if (!product) throw notFound('Product');
    if (!warehouse) throw notFound('Warehouse');

    // Ensure the level row exists, then lock it for the rest of the transaction.
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "StockLevel" ("id", "organizationId", "productId", "warehouseId", "quantity", "averageCost", "updatedAt")
      VALUES (${randomUUID()}, ${i.organizationId}, ${i.productId}, ${i.warehouseId}, 0, ${D(product.costPrice).toFixed(4)}::numeric, now())
      ON CONFLICT ("productId", "warehouseId") DO NOTHING`);
    const [level] = await tx.$queryRaw<{ quantity: Prisma.Decimal; averageCost: Prisma.Decimal }[]>(Prisma.sql`
      SELECT "quantity", "averageCost" FROM "StockLevel"
      WHERE "organizationId" = ${i.organizationId} AND "productId" = ${i.productId} AND "warehouseId" = ${i.warehouseId}
      FOR UPDATE`);
    if (!level) throw notFound('Stock level');

    const oldQty = D(level.quantity);
    const oldAvg = D(level.averageCost);
    const newQty = oldQty.plus(delta);
    if (newQty.isNegative() && !i.allowNegative) {
      throw unprocessable('INSUFFICIENT_STOCK', `Insufficient stock: ${oldQty.toFixed(4)} on hand, ${delta.abs().toFixed(4)} requested`);
    }

    let unitCost = oldAvg;
    let newAvg = oldAvg;
    if (delta.isPositive()) {
      unitCost = i.unitCost !== undefined ? r4(i.unitCost) : oldAvg;
      // Moving average over the on-hand quantity; a non-positive balance restarts the average at the incoming cost.
      newAvg = oldQty.isPositive() ? r4(oldQty.times(oldAvg).plus(delta.times(unitCost)).dividedBy(newQty)) : unitCost;
    }
    const totalCost = r4(delta.abs().times(unitCost));
    // Quantity and value columns are Decimal(19,4): 10^15 or more would overflow in the database (a 500).
    if (totalCost.greaterThanOrEqualTo(MAX_AMOUNT) || newQty.abs().greaterThanOrEqualTo(MAX_AMOUNT)) throw unprocessable('AMOUNT_TOO_LARGE', 'The quantity or value of this stock movement is too large');

    await tx.$executeRaw(Prisma.sql`
      UPDATE "StockLevel" SET "quantity" = ${newQty.toFixed(4)}::numeric, "averageCost" = ${newAvg.toFixed(4)}::numeric, "updatedAt" = now()
      WHERE "organizationId" = ${i.organizationId} AND "productId" = ${i.productId} AND "warehouseId" = ${i.warehouseId}`);

    return tx.stockMovement.create({
      data: {
        organizationId: i.organizationId,
        productId: i.productId,
        warehouseId: i.warehouseId,
        type: i.type,
        quantity: delta.toFixed(4),
        unitCost: unitCost.toFixed(4),
        totalCost: totalCost.toFixed(4),
        balanceAfter: newQty.toFixed(4),
        referenceType: i.referenceType,
        referenceId: i.referenceId,
        transferGroupId: i.transferGroupId,
        reason: i.reason,
        journalEntryId: i.journalEntryId,
        createdById: i.createdById,
        movedAt: i.movedAt ?? new Date(),
      },
    });
  }

  /** Total on-hand across warehouses (or one warehouse). */
  async onHand(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, organizationId: string, productId: string, warehouseId?: string) {
    const [row] = await tx.$queryRaw<{ qty: Prisma.Decimal | null }[]>(Prisma.sql`
      SELECT COALESCE(SUM("quantity"), 0) AS qty FROM "StockLevel"
      WHERE "organizationId" = ${organizationId} AND "productId" = ${productId} ${warehouseId ? Prisma.sql`AND "warehouseId" = ${warehouseId}` : Prisma.empty}`);
    return row?.qty ? D(row.qty) : ZERO;
  }
}

// ---------------------------------------------------------------------------------------------
// Additional contract (Phase 4 inventory module). `StockService.adjust` above is unchanged.
// ---------------------------------------------------------------------------------------------

/**
 * Ensure the StockLevel rows exist and lock them in a deterministic order (by warehouse id), so two
 * transactions that touch the same product in several warehouses (A->B vs B->A transfers) can never
 * deadlock. Call before `adjust` when one transaction moves stock in more than one warehouse.
 */
export async function lockStockLevels(tx: Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>, organizationId: string, productId: string, warehouseIds: string[]) {
  for (const warehouseId of [...new Set(warehouseIds)].sort()) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "StockLevel" ("id", "organizationId", "productId", "warehouseId", "quantity", "averageCost", "updatedAt")
      SELECT ${randomUUID()}, ${organizationId}, p."id", ${warehouseId}, 0, p."costPrice", now() FROM "Product" p
      WHERE p."id" = ${productId} AND p."organizationId" = ${organizationId}
      ON CONFLICT ("productId", "warehouseId") DO NOTHING`);
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "StockLevel" WHERE "organizationId" = ${organizationId} AND "productId" = ${productId} AND "warehouseId" = ${warehouseId} FOR UPDATE`);
  }
}

/** Links already-written movements to the journal entry that valued them (the only column ever changed after insert). */
export async function linkStockJournal(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, organizationId: string, movementIds: string[], journalEntryId: string) {
  if (!movementIds.length) return;
  await tx.$executeRaw(Prisma.sql`UPDATE "StockMovement" SET "journalEntryId" = ${journalEntryId} WHERE "organizationId" = ${organizationId} AND "id" IN (${Prisma.join(movementIds)})`);
}
