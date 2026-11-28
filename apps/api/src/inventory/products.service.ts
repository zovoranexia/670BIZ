import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { toCsv } from '../accounting/reports.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, r4, ZERO } from '../common/money.js';
import { paged, skipTake } from '../common/pagination.js';
import { PrismaService, type TenantDb, type TenantTx } from '../prisma/prisma.service.js';
import { parseCsv } from './csv.js';
import type { categoryBody, categoryPatch, importBody, productCreate, productExportQuery, productListQuery, productPatch } from './inventory.schemas.js';
import { allowed, dayOf, out, parseSort } from './shared.js';

type Db = TenantDb | TenantTx;
type ProductData = Prisma.ProductUncheckedCreateInput;

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const SORT_KEYS = ['name', 'sku', 'salePrice', 'costPrice', 'createdAt'] as const;

export interface ImportRowError {
  row: number;
  sku: string;
  errors: string[];
}
export interface ImportResult {
  dryRun: boolean;
  totalRows: number;
  validRows: number;
  toCreate: number;
  toUpdate: number;
  created: number;
  updated: number;
  categoriesToCreate: string[];
  errors: ImportRowError[];
  committed: boolean;
}

interface ParsedRow {
  row: number;
  sku: string;
  create?: Prisma.ProductUncheckedCreateInput;
  update?: { id: string; data: Prisma.ProductUncheckedUpdateInput };
  categoryName?: string;
}

const HEADER_ALIASES: Record<string, string> = {
  sku: 'sku', code: 'sku', barcode: 'barcode', ean: 'barcode', name: 'name', description: 'description', type: 'type', category: 'category', unit: 'unit', uom: 'unit',
  saleprice: 'salePrice', price: 'salePrice', sellingprice: 'salePrice', costprice: 'costPrice', cost: 'costPrice', taxrate: 'taxRate', tax: 'taxRate',
  trackinventory: 'trackInventory', trackstock: 'trackInventory', reorderlevel: 'reorderLevel', reorderquantity: 'reorderQuantity', reorderqty: 'reorderQuantity',
  sellable: 'isSellable', issellable: 'isSellable', purchasable: 'isPurchasable', ispurchasable: 'isPurchasable', active: 'isActive', isactive: 'isActive',
};
const normHeader = (h: string) => h.trim().toLowerCase().replace(/[\s_\-]/g, '');

function parseBool(v: string): boolean | undefined {
  const s = v.trim().toLowerCase();
  if (['true', 'yes', 'y', '1', 'sim', 'ya'].includes(s)) return true;
  if (['false', 'no', 'n', '0', 'nao', 'não', 'tidak'].includes(s)) return false;
  return undefined;
}

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------ helpers

  /** Serialises SKU/barcode checks per organization so two concurrent creates cannot both pass them. */
  private async lockCodes(tx: Db, orgId: string) {
    await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`product-codes:${orgId}`}))`;
  }

  private async assertUnique(db: Db, sku: string | undefined, barcode: string | null | undefined, selfId?: string) {
    if (sku) {
      const dup = await db.product.findFirst({ where: { sku: { equals: sku, mode: 'insensitive' }, ...(selfId ? { id: { not: selfId } } : {}) }, select: { id: true, name: true, deletedAt: true } });
      if (dup) {
        throw conflict('DUPLICATE_SKU', dup.deletedAt ? `SKU "${sku}" belongs to a deleted product ("${dup.name}"). Restore it or choose another SKU.` : `SKU "${sku}" is already used by "${dup.name}"`, { productId: dup.id, deleted: !!dup.deletedAt });
      }
    }
    if (barcode) {
      const dup = await db.product.findFirst({ where: { barcode, ...(selfId ? { id: { not: selfId } } : {}) }, select: { id: true, name: true, deletedAt: true } });
      if (dup) throw conflict('DUPLICATE_BARCODE', `Barcode "${barcode}" is already used by "${dup.name}"${dup.deletedAt ? ' (deleted)' : ''}`, { productId: dup.id, deleted: !!dup.deletedAt });
    }
  }

  private async checkRefs(db: Db, b: { categoryId?: string | null; taxRateId?: string | null; incomeAccountId?: string | null; expenseAccountId?: string | null; inventoryAccountId?: string | null }) {
    if (b.categoryId && !(await db.productCategory.findFirst({ where: { id: b.categoryId, isActive: true }, select: { id: true } }))) throw badRequest('INVALID_CATEGORY', 'Category not found or inactive');
    if (b.taxRateId && !(await db.taxRate.findFirst({ where: { id: b.taxRateId, isActive: true }, select: { id: true } }))) throw badRequest('INVALID_TAX_RATE', 'Tax rate not found or inactive');
    const acct = async (accountId: string | null | undefined, types: string[], field: string) => {
      if (!accountId) return;
      const a = await db.account.findFirst({ where: { id: accountId, isActive: true, isPostable: true }, select: { type: true } });
      if (!a) throw badRequest('INVALID_ACCOUNT', `${field}: account not found, inactive or not postable`);
      if (!types.includes(a.type)) throw badRequest('INVALID_ACCOUNT', `${field}: account must be of type ${types.join(' or ')}`);
    };
    await acct(b.incomeAccountId, ['REVENUE'], 'Income account');
    await acct(b.expenseAccountId, ['EXPENSE', 'ASSET'], 'Expense account');
    await acct(b.inventoryAccountId, ['ASSET'], 'Inventory account');
  }

  private async onHand(db: Db, productId: string): Promise<Prisma.Decimal> {
    const agg = await db.stockLevel.aggregate({ where: { productId }, _sum: { quantity: true } });
    return D(agg._sum.quantity ?? 0);
  }

  /** Ids of tracked, active products whose total on-hand is at or below their reorder level. */
  async lowStockIds(orgId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p."id" FROM "Product" p
      LEFT JOIN (SELECT "productId", SUM("quantity") AS qty FROM "StockLevel" WHERE "organizationId" = ${orgId} GROUP BY "productId") s ON s."productId" = p."id"
      WHERE p."organizationId" = ${orgId} AND p."deletedAt" IS NULL AND p."isActive" AND p."trackInventory" AND p."reorderLevel" IS NOT NULL
        AND COALESCE(s.qty, 0) <= p."reorderLevel"`);
    return rows.map((r) => r.id);
  }

  private async categoryScope(db: Db, categoryId: string): Promise<string[]> {
    const all = await db.productCategory.findMany({ select: { id: true, parentId: true } });
    const ids = new Set([categoryId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of all) if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) (ids.add(c.id), (grew = true));
    }
    return [...ids];
  }

  // ------------------------------------------------------------------ list / export

  private async buildWhere(ctx: AuthContext, q: Partial<z.infer<typeof productListQuery>>): Promise<Prisma.ProductWhereInput> {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.ProductWhereInput[] = [q.deleted ? { deletedAt: { not: null } } : { deletedAt: null }];
    if (q.categoryId) and.push({ categoryId: { in: await this.categoryScope(db, q.categoryId) } });
    if (q.type) and.push({ type: q.type });
    if (q.status) and.push({ isActive: q.status === 'active' });
    if (q.sellable !== undefined) and.push({ isSellable: q.sellable });
    if (q.purchasable !== undefined) and.push({ isPurchasable: q.purchasable });
    if (q.tracked !== undefined) and.push({ trackInventory: q.tracked });
    if (q.lowStock) and.push({ id: { in: await this.lowStockIds(ctx.orgId) } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { sku: contains }, { barcode: contains }] });
    }
    return { AND: and };
  }

  async list(ctx: AuthContext, q: z.infer<typeof productListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = await this.buildWhere(ctx, q);
    const [items, total] = await Promise.all([
      db.product.findMany({ where, orderBy: parseSort(q.sort, SORT_KEYS, [{ name: 'asc' }, { id: 'asc' }]), include: { category: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.product.count({ where }),
    ]);
    const ids = items.map((p) => p.id);
    const sums = ids.length ? await db.stockLevel.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _sum: { quantity: true } }) : [];
    const onHand = new Map(sums.map((s) => [s.productId, D(s._sum.quantity ?? 0)]));
    return paged(
      out(items.map((p) => {
        const qty = onHand.get(p.id) ?? ZERO;
        return { ...p, onHand: qty, lowStock: p.trackInventory && p.isActive && p.reorderLevel !== null && qty.lessThanOrEqualTo(p.reorderLevel) };
      })),
      total,
      q,
    );
  }

  async exportCsv(ctx: AuthContext, q: z.infer<typeof productExportQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = await this.buildWhere(ctx, q);
    const items = await db.product.findMany({ where, orderBy: [{ sku: 'asc' }], include: { category: { select: { name: true } } }, take: 10_000 });
    const taxIds = [...new Set(items.map((p) => p.taxRateId).filter((x): x is string => !!x))];
    const taxes = taxIds.length ? await db.taxRate.findMany({ where: { id: { in: taxIds } }, select: { id: true, name: true } }) : [];
    const taxName = new Map(taxes.map((t) => [t.id, t.name]));
    const sums = items.length ? await db.stockLevel.groupBy({ by: ['productId'], _sum: { quantity: true } }) : [];
    const onHand = new Map(sums.map((s) => [s.productId, D(s._sum.quantity ?? 0).toFixed(4)]));
    const b = (v: boolean) => (v ? 'true' : 'false');
    return toCsv(
      ['sku', 'barcode', 'name', 'description', 'type', 'category', 'unit', 'salePrice', 'costPrice', 'taxRate', 'trackInventory', 'reorderLevel', 'reorderQuantity', 'sellable', 'purchasable', 'active', 'onHand'],
      items.map((p) => [p.sku, p.barcode, p.name, p.description, p.type, p.category?.name, p.unit, D(p.salePrice).toFixed(4), D(p.costPrice).toFixed(4), p.taxRateId ? taxName.get(p.taxRateId) : '', b(p.trackInventory), p.reorderLevel === null ? '' : D(p.reorderLevel).toFixed(4), p.reorderQuantity === null ? '' : D(p.reorderQuantity).toFixed(4), b(p.isSellable), b(p.isPurchasable), b(p.isActive), onHand.get(p.id) ?? '0.0000']),
    );
  }

  // ------------------------------------------------------------------ detail

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.product.findFirst({
      where: { id },
      include: {
        category: { select: { id: true, name: true } },
        incomeAccount: { select: { id: true, code: true, name: true } },
        expenseAccount: { select: { id: true, code: true, name: true } },
        inventoryAccount: { select: { id: true, code: true, name: true } },
      },
    });
    if (!p) throw notFound('Product');
    const [taxRate, levels] = await Promise.all([
      p.taxRateId ? db.taxRate.findFirst({ where: { id: p.taxRateId }, select: { id: true, name: true, ratePercent: true } }) : null,
      db.stockLevel.findMany({ where: { productId: id }, include: { warehouse: { select: { id: true, name: true, code: true, isActive: true, isDefault: true } } }, orderBy: { warehouse: { name: 'asc' } } }),
    ]);
    const stock = levels.map((l) => ({ warehouse: l.warehouse, quantity: l.quantity, averageCost: l.averageCost, value: r4(D(l.quantity).times(l.averageCost)) }));
    const onHand = stock.reduce((s, l) => s.plus(l.quantity), ZERO);
    const stockValue = stock.reduce((s, l) => s.plus(l.value), ZERO);

    // Where-used: only the sections the caller may read.
    const whereUsed: Record<string, unknown> = {};
    if (allowed(ctx, 'invoice:read')) {
      const rows = await db.invoiceLine.findMany({
        where: { productId: id, invoice: { organizationId: ctx.orgId } },
        orderBy: [{ invoice: { issueDate: 'desc' } }, { id: 'desc' }],
        take: 10,
        select: { id: true, quantity: true, unitPrice: true, lineTotal: true, invoice: { select: { id: true, number: true, status: true, issueDate: true, currencyCode: true, contact: { select: { id: true, name: true } } } } },
      });
      whereUsed.invoices = rows.map((r) => ({ lineId: r.id, quantity: r.quantity, unitPrice: r.unitPrice, lineTotal: r.lineTotal, invoiceId: r.invoice.id, number: r.invoice.number, status: r.invoice.status, issueDate: dayOf(r.invoice.issueDate), currencyCode: r.invoice.currencyCode, customer: r.invoice.contact }));
    }
    if (allowed(ctx, 'purchase_order:read')) {
      const rows = await db.purchaseOrderLine.findMany({
        where: { productId: id, purchaseOrder: { organizationId: ctx.orgId } },
        orderBy: [{ purchaseOrder: { orderDate: 'desc' } }, { id: 'desc' }],
        take: 10,
        select: { id: true, quantity: true, receivedQuantity: true, unitCost: true, purchaseOrder: { select: { id: true, number: true, status: true, orderDate: true, supplier: { select: { id: true, name: true } } } } },
      });
      whereUsed.purchaseOrders = rows.map((r) => ({ lineId: r.id, quantity: r.quantity, receivedQuantity: r.receivedQuantity, unitCost: r.unitCost, purchaseOrderId: r.purchaseOrder.id, number: r.purchaseOrder.number, status: r.purchaseOrder.status, orderDate: dayOf(r.purchaseOrder.orderDate), supplier: r.purchaseOrder.supplier }));
    }
    if (allowed(ctx, 'bill:read')) {
      const rows = await db.billLine.findMany({
        where: { productId: id, bill: { organizationId: ctx.orgId } },
        orderBy: [{ bill: { billDate: 'desc' } }, { id: 'desc' }],
        take: 10,
        select: { id: true, quantity: true, unitCost: true, lineTotal: true, bill: { select: { id: true, number: true, status: true, billDate: true, supplier: { select: { id: true, name: true } } } } },
      });
      whereUsed.bills = rows.map((r) => ({ lineId: r.id, quantity: r.quantity, unitCost: r.unitCost, lineTotal: r.lineTotal, billId: r.bill.id, number: r.bill.number, status: r.bill.status, billDate: dayOf(r.bill.billDate), supplier: r.bill.supplier }));
    }
    return out({ ...p, taxRate, stock, onHand, stockValue, lowStock: p.trackInventory && p.isActive && p.reorderLevel !== null && onHand.lessThanOrEqualTo(p.reorderLevel), whereUsed });
  }

  // ------------------------------------------------------------------ write

  private toData(b: Partial<z.infer<typeof productCreate>>): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(b)) if (v !== undefined) data[k] = v;
    if ('barcode' in data) data.barcode = (data.barcode as string | null)?.trim() ? data.barcode : null;
    if ('translations' in data) data.translations = data.translations === null ? Prisma.DbNull : this.cleanTranslations(data.translations as Record<string, { name?: string; description?: string }>);
    return data;
  }

  private cleanTranslations(t: Record<string, { name?: string; description?: string }>) {
    const o: Record<string, { name?: string; description?: string }> = {};
    for (const [loc, v] of Object.entries(t)) {
      const entry = { ...(v.name?.trim() ? { name: v.name.trim() } : {}), ...(v.description?.trim() ? { description: v.description.trim() } : {}) };
      if (Object.keys(entry).length) o[loc] = entry;
    }
    return o;
  }

  async create(ctx: AuthContext, b: z.infer<typeof productCreate>) {
    if (b.type === 'SERVICE' && b.trackInventory) throw badRequest('SERVICE_NOT_TRACKABLE', 'Services cannot track inventory');
    const db = this.prisma.tenant(ctx.orgId);
    const created = await db.$transaction(async (tx) => {
      await this.lockCodes(tx, ctx.orgId);
      await this.checkRefs(tx, b);
      const data = this.toData({ ...b, trackInventory: b.trackInventory ?? false });
      await this.assertUnique(tx, b.sku, data.barcode as string | null | undefined);
      return tx.product.create({ data: data as never, include: { category: { select: { id: true, name: true } } } });
    });
    return out(created);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof productPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const updated = await db.$transaction(async (tx) => {
      await this.lockCodes(tx, ctx.orgId);
      const cur = await tx.product.findFirst({ where: { id, deletedAt: null } });
      if (!cur) throw notFound('Product');
      const type = b.type ?? cur.type;
      const track = b.trackInventory ?? cur.trackInventory;
      if (type === 'SERVICE' && track) throw badRequest('SERVICE_NOT_TRACKABLE', 'Services cannot track inventory');
      if ((cur.trackInventory && !track) || (cur.type === 'PRODUCT' && type === 'SERVICE')) {
        if (!(await this.onHand(tx, id)).isZero()) throw conflict('PRODUCT_HAS_STOCK', 'Stop tracking or change the type only after the on-hand quantity is zero');
      }
      await this.checkRefs(tx, b);
      const data = this.toData(b);
      await this.assertUnique(tx, b.sku, data.barcode as string | null | undefined, id);
      return tx.product.update({ where: { id }, data: data as never, include: { category: { select: { id: true, name: true } } } });
    });
    return out(updated);
  }

  /** Soft delete. History (movements, invoice/bill lines) keeps pointing at the row; the SKU stays reserved (restorable). */
  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const cur = await tx.product.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
      if (!cur) throw notFound('Product');
      if (!(await this.onHand(tx, id)).isZero()) throw conflict('PRODUCT_HAS_STOCK', 'Cannot delete a product that still has stock on hand. Adjust the stock to zero first.');
      await tx.product.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } });
    });
  }

  async restore(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.product.findFirst({ where: { id, deletedAt: { not: null } }, select: { id: true } });
    if (!cur) throw notFound('Deleted product');
    return out(await db.product.update({ where: { id }, data: { deletedAt: null, isActive: true }, include: { category: { select: { id: true, name: true } } } }));
  }

  // ------------------------------------------------------------------ categories

  async categories(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [cats, counts] = await Promise.all([db.productCategory.findMany({ orderBy: [{ name: 'asc' }] }), db.product.groupBy({ by: ['categoryId'], where: { deletedAt: null, categoryId: { not: null } }, _count: true })]);
    const n = new Map(counts.map((c) => [c.categoryId, c._count]));
    return cats.map((c) => ({ ...c, productCount: n.get(c.id) ?? 0 }));
  }

  private async assertCategoryName(db: Db, name: string, parentId: string | null | undefined, selfId?: string) {
    const dup = await db.productCategory.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, parentId: parentId ?? null, ...(selfId ? { id: { not: selfId } } : {}) }, select: { id: true } });
    if (dup) throw conflict('DUPLICATE_CATEGORY', `A category named "${name}" already exists here`);
  }

  async createCategory(ctx: AuthContext, b: z.infer<typeof categoryBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    return db.$transaction(async (tx) => {
      await this.lockCodes(tx, ctx.orgId);
      if (b.parentId && !(await tx.productCategory.findFirst({ where: { id: b.parentId }, select: { id: true } }))) throw badRequest('INVALID_CATEGORY', 'Parent category not found');
      await this.assertCategoryName(tx, b.name, b.parentId);
      return tx.productCategory.create({ data: { name: b.name, parentId: b.parentId ?? null, isActive: b.isActive ?? true } as never });
    });
  }

  async updateCategory(ctx: AuthContext, id: string, b: z.infer<typeof categoryPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    return db.$transaction(async (tx) => {
      await this.lockCodes(tx, ctx.orgId);
      const cur = await tx.productCategory.findFirst({ where: { id } });
      if (!cur) throw notFound('Category');
      if (b.parentId !== undefined && b.parentId !== null) {
        if (b.parentId === id || (await this.categoryScope(tx, id)).includes(b.parentId)) throw badRequest('INVALID_CATEGORY', 'A category cannot be moved under itself');
        if (!(await tx.productCategory.findFirst({ where: { id: b.parentId }, select: { id: true } }))) throw badRequest('INVALID_CATEGORY', 'Parent category not found');
      }
      await this.assertCategoryName(tx, b.name ?? cur.name, b.parentId === undefined ? cur.parentId : b.parentId, id);
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) if (v !== undefined) data[k] = v;
      return tx.productCategory.update({ where: { id }, data: data as never });
    });
  }

  async removeCategory(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.productCategory.findFirst({ where: { id }, select: { id: true } });
    if (!cur) throw notFound('Category');
    const [products, children] = await Promise.all([db.product.count({ where: { categoryId: id } }), db.productCategory.count({ where: { parentId: id } })]);
    if (products || children) throw conflict('CATEGORY_IN_USE', 'Move or delete the category\'s products and sub-categories first');
    await db.productCategory.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ lookups for forms

  async lookups(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [org, categories, taxRates, accounts, warehouses] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } }),
      db.productCategory.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, parentId: true } }),
      db.taxRate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, ratePercent: true, isDefault: true } }),
      db.account.findMany({ where: { isActive: true, isPostable: true, type: { in: ['REVENUE', 'EXPENSE', 'ASSET'] } }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, type: true, subtype: true, systemKey: true } }),
      db.warehouse.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, code: true, isDefault: true } }),
    ]);
    return out({ currency: org.baseCurrencyCode, categories, taxRates, accounts, warehouses });
  }

  // ------------------------------------------------------------------ CSV import

  async importCsv(ctx: AuthContext, b: z.infer<typeof importBody>): Promise<ImportResult> {
    let rows: string[][];
    try {
      rows = parseCsv(b.csv);
    } catch (e) {
      throw badRequest('IMPORT_INVALID_CSV', e instanceof Error ? e.message : 'Invalid CSV');
    }
    const header = (rows.shift() ?? []).map((h) => HEADER_ALIASES[normHeader(h)] ?? null);
    if (!header.includes('sku') || !header.includes('name')) throw badRequest('IMPORT_MISSING_COLUMNS', 'The CSV needs at least the columns "sku" and "name" in the first row');
    const dataRows = rows.map((cells, i) => ({ line: i + 2, cells })).filter((r) => r.cells.some((c) => c.trim() !== ''));
    if (dataRows.length === 0) throw badRequest('IMPORT_EMPTY', 'The CSV has a header but no data rows');
    if (dataRows.length > 1000) throw badRequest('IMPORT_TOO_LARGE', 'Import at most 1000 rows at a time');

    const db = this.prisma.tenant(ctx.orgId);
    if (b.dryRun) return this.runImport(ctx, db, header, dataRows, b, null);

    return db.$transaction(async (tx) => {
      await this.lockCodes(tx, ctx.orgId);
      return this.runImport(ctx, tx, header, dataRows, b, tx);
    }, { timeout: 60_000 });
  }

  private async runImport(ctx: AuthContext, db: Db, header: (string | null)[], dataRows: { line: number; cells: string[] }[], b: z.infer<typeof importBody>, commitTx: TenantTx | null): Promise<ImportResult> {
    const [categories, taxRates] = await Promise.all([db.productCategory.findMany({ select: { id: true, name: true, parentId: true } }), db.taxRate.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true } })]);
    const catByName = new Map(categories.filter((c) => !c.parentId).map((c) => [c.name.toLowerCase(), c.id]));
    const taxByKey = new Map<string, string>();
    for (const t of taxRates) {
      taxByKey.set(t.name.toLowerCase(), t.id);
      if (t.code) taxByKey.set(t.code.toLowerCase(), t.id);
    }

    const skus = dataRows.map((r) => (r.cells[header.indexOf('sku')] ?? '').trim()).filter(Boolean);
    const barcodes = dataRows.map((r) => (header.includes('barcode') ? (r.cells[header.indexOf('barcode')] ?? '').trim() : '')).filter(Boolean);
    const existing = skus.length ? await db.product.findMany({ where: { OR: skus.map((s) => ({ sku: { equals: s, mode: 'insensitive' as const } })) }, select: { id: true, sku: true, deletedAt: true, type: true, trackInventory: true } }) : [];
    const existingBySku = new Map(existing.map((p) => [p.sku.toLowerCase(), p]));
    const barcodeOwners = barcodes.length ? await db.product.findMany({ where: { barcode: { in: barcodes } }, select: { id: true, barcode: true } }) : [];
    const barcodeOwner = new Map(barcodeOwners.map((p) => [p.barcode!, p.id]));

    const errors: ImportRowError[] = [];
    const parsed: ParsedRow[] = [];
    const seenSku = new Set<string>();
    const seenBarcode = new Set<string>();
    const newCategories = new Set<string>();

    for (const r of dataRows) {
      const cell = (key: string) => {
        const i = header.indexOf(key);
        return i < 0 ? '' : (r.cells[i] ?? '').trim();
      };
      const has = (key: string) => header.includes(key) && cell(key) !== '';
      const errs: string[] = [];
      const sku = cell('sku');
      const name = cell('name');
      if (!sku) errs.push('SKU is required');
      else if (sku.length > 64) errs.push('SKU is longer than 64 characters');
      if (sku && seenSku.has(sku.toLowerCase())) errs.push('Duplicate SKU in this file');
      seenSku.add(sku.toLowerCase());
      const ex = existingBySku.get(sku.toLowerCase());
      if (ex?.deletedAt) errs.push('SKU belongs to a deleted product');
      else if (ex && !b.updateExisting) errs.push('SKU already exists (enable "update existing" to change it)');
      if (!ex && !name) errs.push('Name is required');
      if (name.length > 200) errs.push('Name is longer than 200 characters');

      const data: Record<string, unknown> = {};
      if (name) data.name = name;
      if (has('description')) data.description = cell('description').slice(0, 4000);
      let type: 'PRODUCT' | 'SERVICE' | undefined;
      if (has('type')) {
        const t = cell('type').toUpperCase();
        if (t === 'PRODUCT' || t === 'SERVICE') (type = t), (data.type = t);
        else errs.push('Type must be PRODUCT or SERVICE');
      }
      if (has('unit')) data.unit = cell('unit').slice(0, 20);
      for (const key of ['salePrice', 'costPrice', 'reorderLevel', 'reorderQuantity'] as const) {
        if (!has(key)) continue;
        if (MONEY.test(cell(key))) data[key] = cell(key);
        else errs.push(`${key} must be a non-negative number with up to 4 decimals (use a dot as the decimal separator)`);
      }
      for (const [key, field] of [['trackInventory', 'trackInventory'], ['isSellable', 'isSellable'], ['isPurchasable', 'isPurchasable'], ['isActive', 'isActive']] as const) {
        if (!has(key)) continue;
        const v = parseBool(cell(key));
        if (v === undefined) errs.push(`${field} must be true or false`);
        else data[field] = v;
      }
      const effectiveType = type ?? ex?.type ?? 'PRODUCT';
      if (effectiveType === 'SERVICE' && (data.trackInventory === true || (data.trackInventory === undefined && ex?.trackInventory))) errs.push('Services cannot track inventory');
      if (has('taxRate')) {
        const id = taxByKey.get(cell('taxRate').toLowerCase());
        if (id) data.taxRateId = id;
        else errs.push(`Unknown tax rate "${cell('taxRate')}"`);
      }
      let categoryName: string | undefined;
      if (has('category')) {
        categoryName = cell('category').slice(0, 120);
        const id = catByName.get(categoryName.toLowerCase());
        if (id) data.categoryId = id;
        else if (commitTx === null) newCategories.add(categoryName);
      }
      if (has('barcode')) {
        const bc = cell('barcode').slice(0, 64);
        const owner = barcodeOwner.get(bc);
        if (seenBarcode.has(bc)) errs.push('Duplicate barcode in this file');
        else if (owner && owner !== ex?.id) errs.push(`Barcode "${bc}" is already used by another product`);
        seenBarcode.add(bc);
        data.barcode = bc;
      }
      if (ex && !ex.deletedAt && type && ex.type === 'PRODUCT' && type === 'SERVICE' && !(await this.onHand(db, ex.id)).isZero()) errs.push('Cannot change a product with stock on hand to a service');
      if (ex && !ex.deletedAt && data.trackInventory === false && ex.trackInventory && !(await this.onHand(db, ex.id)).isZero()) errs.push('Cannot stop tracking a product with stock on hand');

      if (errs.length) {
        errors.push({ row: r.line, sku, errors: errs });
        continue;
      }
      if (ex) parsed.push({ row: r.line, sku, update: { id: ex.id, data: data as Prisma.ProductUncheckedUpdateInput }, categoryName });
      else parsed.push({ row: r.line, sku, create: { sku, name, type: 'PRODUCT', ...data, trackInventory: (data.trackInventory as boolean | undefined) ?? false } as ProductData, categoryName });
    }

    const result: ImportResult = {
      dryRun: commitTx === null,
      totalRows: dataRows.length,
      validRows: parsed.length,
      toCreate: parsed.filter((p) => p.create).length,
      toUpdate: parsed.filter((p) => p.update).length,
      created: 0,
      updated: 0,
      categoriesToCreate: [...newCategories].sort(),
      errors,
      committed: false,
    };
    if (commitTx === null) return result;
    if (errors.length && !b.skipInvalid) throw unprocessable('IMPORT_HAS_ERRORS', `${errors.length} row(s) have errors; nothing was imported`, result);
    if (parsed.length === 0) throw unprocessable('IMPORT_HAS_ERRORS', 'No valid rows to import', result);

    const created = new Map(catByName);
    for (const p of parsed) {
      let categoryId: string | undefined;
      if (p.categoryName) {
        const key = p.categoryName.toLowerCase();
        if (!created.has(key)) created.set(key, (await commitTx.productCategory.create({ data: { name: p.categoryName } as never })).id);
        categoryId = created.get(key);
      }
      if (p.create) {
        await commitTx.product.create({ data: { ...p.create, ...(categoryId ? { categoryId } : {}) } as never });
        result.created++;
      } else if (p.update) {
        await commitTx.product.update({ where: { id: p.update.id }, data: { ...p.update.data, ...(categoryId ? { categoryId } : {}) } as never });
        result.updated++;
      }
    }
    result.committed = true;
    result.categoriesToCreate = [];
    return result;
  }
}
