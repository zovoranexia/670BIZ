import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';
import { amount, boolQuery, id, positiveAmount } from './shared.js';

const nullableId = id.nullable().optional();
const httpUrl = z.string().trim().max(500).refine((u) => /^https?:\/\/\S+$/i.test(u), 'Use an http(s) URL');

/** Per-locale copy of name/description: { pt: { name, description }, tet: {...}, id: {...} }. */
export const translationsSchema = z.partialRecord(
  z.enum(['en', 'pt', 'tet', 'id']),
  z.object({ name: z.string().trim().max(200).optional(), description: z.string().trim().max(4000).optional() }),
);

// ------------------------------------------------------------------ products
const productFields = {
  type: z.enum(['PRODUCT', 'SERVICE']),
  sku: z.string().trim().min(1).max(64),
  barcode: z.string().trim().max(64).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  categoryId: nullableId,
  unit: z.string().trim().min(1).max(20),
  salePrice: amount,
  costPrice: amount,
  taxRateId: nullableId,
  trackInventory: z.boolean(),
  reorderLevel: amount.nullable().optional(),
  reorderQuantity: amount.nullable().optional(),
  incomeAccountId: nullableId,
  expenseAccountId: nullableId,
  inventoryAccountId: nullableId,
  isSellable: z.boolean(),
  isPurchasable: z.boolean(),
  isActive: z.boolean(),
  imageUrl: httpUrl.nullable().optional(),
  translations: translationsSchema.nullable().optional(),
};

/** Defaults are applied here only: Zod 4 `.partial()` would re-apply them on every PATCH. */
export const productCreate = z.object({
  ...productFields,
  type: productFields.type.default('PRODUCT'),
  unit: productFields.unit.default('pcs'),
  salePrice: productFields.salePrice.default('0'),
  costPrice: productFields.costPrice.default('0'),
  trackInventory: productFields.trackInventory.optional(),
  isSellable: productFields.isSellable.default(true),
  isPurchasable: productFields.isPurchasable.default(true),
  isActive: productFields.isActive.default(true),
});
/** `productFields` carries no defaults, so `.partial()` is safe for PATCH. */
export const productPatch = z.object(productFields).partial();

export const productListQuery = pageQuery.extend({
  categoryId: id.optional(),
  type: z.enum(['PRODUCT', 'SERVICE']).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  lowStock: boolQuery.optional(),
  sellable: boolQuery.optional(),
  purchasable: boolQuery.optional(),
  tracked: boolQuery.optional(),
  deleted: boolQuery.optional(),
  sort: z.string().max(40).optional(),
});
export const productExportQuery = productListQuery.omit({ page: true, pageSize: true });

export const importBody = z.object({
  csv: z.string().min(1).max(95_000),
  dryRun: z.boolean().default(true),
  updateExisting: z.boolean().default(false),
  /** Commit the valid rows even when other rows have errors (default: all-or-nothing). */
  skipInvalid: z.boolean().default(false),
});

export const categoryBody = z.object({
  name: z.string().trim().min(1).max(120),
  parentId: nullableId,
  isActive: z.boolean().optional(),
});
export const categoryPatch = categoryBody.partial();

// ------------------------------------------------------------------ warehouses
export const warehouseCreate = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  address: z.string().trim().max(300).nullable().optional(),
  isDefault: z.boolean().optional(),
});
export const warehousePatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  code: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()).optional(),
  address: z.string().trim().max(300).nullable().optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

// ------------------------------------------------------------------ stock
export const levelsQuery = pageQuery.extend({
  warehouseId: id.optional(),
  productId: id.optional(),
  categoryId: id.optional(),
  lowOnly: boolQuery.optional(),
  hideZero: boolQuery.optional(),
  sort: z.string().max(40).optional(),
});

export const movementTypes = ['OPENING', 'PURCHASE_RECEIPT', 'SALE', 'POS_SALE', 'SALE_RETURN', 'PURCHASE_RETURN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'DAMAGE'] as const;
export const movementsQuery = pageQuery.extend({
  productId: id.optional(),
  warehouseId: id.optional(),
  type: z.enum(movementTypes).optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  referenceType: z.string().max(40).optional(),
  referenceId: id.optional(),
});

const stockLineBase = { productId: id, quantity: positiveAmount };
export const adjustmentBody = z.object({
  warehouseId: id,
  direction: z.enum(['IN', 'OUT', 'DAMAGE']),
  reason: z.string().trim().min(2).max(300),
  date: dateString.optional(),
  /** Ledger counter-account (id or chart code). Default: UNCATEGORIZED_EXPENSE. */
  counterAccountId: id.optional(),
  /** Replays with the same key return the first result instead of adjusting twice. */
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
  items: z.array(z.object({ ...stockLineBase, unitCost: amount.optional() })).min(1).max(200),
});
export const openingBody = z.object({
  warehouseId: id,
  date: dateString.optional(),
  counterAccountId: id.optional(),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
  items: z.array(z.object({ ...stockLineBase, unitCost: amount })).min(1).max(500),
});
export const transferBody = z.object({
  fromWarehouseId: id,
  toWarehouseId: id,
  note: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
  items: z.array(z.object(stockLineBase)).min(1).max(200),
});
export const lowStockQuery = pageQuery;
