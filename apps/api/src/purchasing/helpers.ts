import { Prisma } from '@prisma/client';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { computeLine, D, ZERO, type Dec } from '../common/money.js';
import type { TenantDb, TenantTx } from '../prisma/prisma.service.js';
import type { BillLineInput, PoLineInput } from './purchasing.schemas.js';

export type Db = TenantDb | TenantTx;
export const raw = (db: Db) => db as unknown as Prisma.TransactionClient;

export const DAY = 86_400_000;
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

/** Documents are posted in the organization's base currency (same rule as invoicing). */
export async function assertBaseCurrency(db: Db, orgId: string, currency?: string | null) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { baseCurrencyCode: true, defaultPaymentTermsDays: true, settings: true } });
  if (currency && currency !== org.baseCurrencyCode) throw unprocessable('FX_NOT_ENABLED', `Documents are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
  return org;
}

export async function loadSupplier(db: Db, supplierId: string) {
  const s = await db.contact.findFirst({ where: { id: supplierId, deletedAt: null, isSupplier: true } });
  if (!s) throw badRequest('SUPPLIER_NOT_FOUND', 'Supplier not found');
  if (s.status === 'BLOCKED') throw conflict('SUPPLIER_BLOCKED', `Supplier "${s.name}" is blocked`);
  return s;
}

export async function loadActiveWarehouse(db: Db, warehouseId: string, label = 'Warehouse') {
  const w = await db.warehouse.findFirst({ where: { id: warehouseId } });
  if (!w) throw notFound(label);
  if (!w.isActive) throw conflict('WAREHOUSE_INACTIVE', `${label} "${w.name}" is inactive`);
  return w;
}

export async function defaultWarehouse(db: Db) {
  return db.warehouse.findFirst({ where: { isDefault: true, isActive: true } });
}

export interface PreparedPoLine {
  productId: string | null;
  description: string;
  quantity: Dec;
  unitCost: Dec;
  taxRateId: string | null;
  taxPercent: Dec;
  lineSubtotal: Dec;
  lineTax: Dec;
  lineTotal: Dec;
}

async function taxMap(db: Db, ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const rows = unique.length ? await db.taxRate.findMany({ where: { id: { in: unique }, isActive: true } }) : [];
  if (rows.length !== unique.length) throw badRequest('TAX_RATE_NOT_FOUND', 'One or more tax rates do not exist or are inactive');
  return new Map(rows.map((t) => [t.id, t]));
}

async function productMap(db: Db, ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const rows = unique.length ? await db.product.findMany({ where: { id: { in: unique }, deletedAt: null } }) : [];
  if (rows.length !== unique.length) throw badRequest('PRODUCT_NOT_FOUND', 'One or more products do not exist');
  const blocked = rows.find((p) => !p.isPurchasable || !p.isActive);
  if (blocked) throw badRequest('PRODUCT_NOT_PURCHASABLE', `"${blocked.name}" is inactive or not marked as purchasable`);
  return new Map(rows.map((p) => [p.id, p]));
}

/** Resolves product/tax defaults and computes every amount with exact decimals. */
export async function preparePoLines(db: Db, lines: PoLineInput[]): Promise<PreparedPoLine[]> {
  const products = await productMap(db, lines.map((l) => l.productId));
  const taxes = await taxMap(db, lines.map((l) => (l.taxRateId === undefined ? products.get(l.productId ?? '')?.taxRateId : l.taxRateId)));
  return lines.map((l) => {
    const p = l.productId ? products.get(l.productId) : undefined;
    const taxRateId = (l.taxRateId === undefined ? p?.taxRateId : l.taxRateId) ?? null;
    const taxPercent = taxRateId ? D(taxes.get(taxRateId)!.ratePercent) : ZERO;
    const c = computeLine({ quantity: l.quantity, unitPrice: l.unitCost, taxPercent });
    return { productId: l.productId ?? null, description: l.description?.trim() || p!.name, quantity: D(l.quantity), unitCost: D(l.unitCost), taxRateId, taxPercent, lineSubtotal: c.lineSubtotal, lineTax: c.lineTax, lineTotal: c.lineTotal };
  });
}

export interface PreparedBillLine extends PreparedPoLine {
  accountId: string;
  /** Tracked inventory product: debits the inventory asset and (for PO-less bills) receives stock when posted. */
  tracked: boolean;
}

/** Bill lines: like PO lines plus the debit account (inventory asset / expense) and the tracked-stock flag. */
export async function prepareBillLines(db: Db, orgId: string, lines: BillLineInput[]): Promise<PreparedBillLine[]> {
  const poShaped = lines.map((l) => ({ ...l, quantity: l.quantity ?? '1' }));
  const products = await productMap(db, lines.map((l) => l.productId));
  const taxes = await taxMap(db, lines.map((l) => (l.taxRateId === undefined ? products.get(l.productId ?? '')?.taxRateId : l.taxRateId)));
  const explicit = [...new Set(lines.map((l) => l.accountId).filter((x): x is string => !!x))];
  const accounts = explicit.length ? await db.account.findMany({ where: { id: { in: explicit }, isActive: true, isPostable: true } }) : [];
  if (accounts.length !== explicit.length) throw badRequest('INVALID_ACCOUNT', 'One or more accounts do not exist, are inactive or are header accounts');
  const bad = accounts.find((a) => a.type !== 'EXPENSE' && a.type !== 'ASSET');
  if (bad) throw badRequest('INVALID_ACCOUNT', `Account ${bad.code} ${bad.name} cannot be debited by a bill (use an expense or asset account)`);
  const sys = await db.account.findMany({ where: { systemKey: { in: ['INVENTORY', 'UNCATEGORIZED_EXPENSE'] } }, select: { id: true, systemKey: true } });
  const sysId = (k: 'INVENTORY' | 'UNCATEGORIZED_EXPENSE') => {
    const a = sys.find((s) => s.systemKey === k);
    if (!a) throw unprocessable('NO_SYSTEM_ACCOUNT', `The chart of accounts has no ${k} account`);
    return a.id;
  };
  return poShaped.map((l) => {
    const p = l.productId ? products.get(l.productId) : undefined;
    const tracked = !!p?.trackInventory;
    const taxRateId = (l.taxRateId === undefined ? p?.taxRateId : l.taxRateId) ?? null;
    const taxPercent = taxRateId ? D(taxes.get(taxRateId)!.ratePercent) : ZERO;
    const c = computeLine({ quantity: l.quantity, unitPrice: l.unitCost, taxPercent });
    const accountId = l.accountId ?? (tracked ? (p!.inventoryAccountId ?? sysId('INVENTORY')) : (p?.expenseAccountId ?? sysId('UNCATEGORIZED_EXPENSE')));
    return { productId: l.productId ?? null, description: l.description?.trim() || p?.name || 'Item', quantity: D(l.quantity), unitCost: D(l.unitCost), taxRateId, taxPercent, lineSubtotal: c.lineSubtotal, lineTax: c.lineTax, lineTotal: c.lineTotal, accountId, tracked };
  });
}

/** Amount columns are Decimal(19,4): anything at or above 10^15 would be a database overflow (a 500), so refuse it up front. */
const MAX_AMOUNT = D('1000000000000000');

export const sumLines = (lines: { lineSubtotal: Dec; lineTax: Dec; lineTotal: Dec }[]) => {
  const subtotal = lines.reduce<Dec>((s, l) => s.plus(l.lineSubtotal), ZERO);
  const taxTotal = lines.reduce<Dec>((s, l) => s.plus(l.lineTax), ZERO);
  const total = subtotal.plus(taxTotal);
  if (total.greaterThanOrEqualTo(MAX_AMOUNT) || lines.some((l) => l.lineSubtotal.greaterThanOrEqualTo(MAX_AMOUNT) || l.lineTotal.greaterThanOrEqualTo(MAX_AMOUNT))) {
    throw badRequest('AMOUNT_TOO_LARGE', 'The document total is too large');
  }
  return { subtotal, taxTotal, total };
};

// ------------------------------------------------------------------ PO billing coverage

export interface BillingLine {
  lineId: string;
  productId: string | null;
  description: string;
  quantity: Dec;
  receivedQuantity: Dec;
  unitCost: Dec;
  taxRateId: string | null;
  position: number;
  /** Quantity still to bill on the chosen basis (ordered or received). */
  billable: Dec;
}

/**
 * How much of each PO line is already covered by non-void bills of the PO (matched by product, or by
 * description for free-text lines, in line order) and how much is still billable.
 */
export async function billingState(db: Db, poId: string, basis: 'ORDERED' | 'RECEIVED'): Promise<BillingLine[]> {
  const lines = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId }, orderBy: { position: 'asc' } });
  const bills = await db.bill.findMany({ where: { purchaseOrderId: poId, status: { not: 'VOID' } }, select: { lines: { select: { productId: true, description: true, quantity: true } } } });
  const key = (productId: string | null, description: string) => (productId ? `p:${productId}` : `d:${description}`);
  const pool = new Map<string, Dec>();
  for (const b of bills) for (const l of b.lines) pool.set(key(l.productId, l.description), (pool.get(key(l.productId, l.description)) ?? ZERO).plus(l.quantity));
  return lines.map((l) => {
    const k = key(l.productId, l.description);
    const available = pool.get(k) ?? ZERO;
    const covered = Prisma.Decimal.min(available, l.quantity);
    pool.set(k, available.minus(covered));
    const target = basis === 'ORDERED' ? D(l.quantity) : D(l.receivedQuantity);
    return { lineId: l.id, productId: l.productId, description: l.description, quantity: D(l.quantity), receivedQuantity: D(l.receivedQuantity), unitCost: D(l.unitCost), taxRateId: l.taxRateId, position: l.position, billable: Prisma.Decimal.max(ZERO, target.minus(covered)) };
  });
}

/** Keeps RECEIVED <-> BILLED in step with the PO's non-void bills. Other statuses are untouched. */
export async function syncPoBilledStatus(db: Db, poId: string | null | undefined) {
  if (!poId) return;
  const po = await db.purchaseOrder.findFirst({ where: { id: poId }, select: { status: true } });
  if (!po || (po.status !== 'RECEIVED' && po.status !== 'BILLED')) return;
  const fully = (await billingState(db, poId, 'ORDERED')).every((l) => l.billable.isZero());
  const next = fully ? 'BILLED' : 'RECEIVED';
  if (next !== po.status) await db.purchaseOrder.update({ where: { id: poId }, data: { status: next } });
}
