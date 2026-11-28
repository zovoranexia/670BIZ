import { z } from 'zod';
import { D } from '../common/money.js';
import { dateString, pageQuery } from '../common/pagination.js';

const id = z.string().min(1).max(40);

/** Positive decimal string with at most 4 decimals ("1250", "12.5", "0.0001"). */
export const positiveAmount = z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/, 'Use a positive amount with at most 15 digits and 4 decimals').refine((v) => /^\d{1,15}(\.\d{1,4})?$/.test(v) && D(v).gt(0), 'Amount must be greater than zero');
/** Zero-or-positive decimal string (Decimal(19,4): at most 15 integer digits, otherwise the database rejects it with a 500). */
export const nonNegativeAmount = z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/, 'Use an amount with at most 15 digits and 4 decimals');
const idempotencyKey = z.string().trim().min(8).max(80);
const periodMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

// ------------------------------------------------------------------ income & expense transactions
export const transactionCreate = z.object({
  type: z.enum(['INCOME', 'EXPENSE']),
  bankAccountId: id,
  // No .default(): applied by the service (Zod 4 .partial() re-applies defaults on patches).
  transactionDate: dateString.optional(),
  amount: positiveAmount,
  accountId: id.optional(),
  categoryId: id.optional(),
  contactId: id.optional(),
  taxRateId: id.optional(),
  description: z.string().trim().max(500).optional(),
  reference: z.string().trim().max(100).optional(),
  idempotencyKey: idempotencyKey.optional(),
});
export type TransactionCreate = z.infer<typeof transactionCreate>;

export const transactionPatch = z.object({
  description: z.string().trim().max(500).nullable().optional(),
  reference: z.string().trim().max(100).nullable().optional(),
  contactId: id.nullable().optional(),
});

export const transactionList = pageQuery.extend({
  type: z.enum(['INCOME', 'EXPENSE']).optional(),
  status: z.enum(['POSTED', 'VOID']).optional(),
  bankAccountId: id.optional(),
  contactId: id.optional(),
  categoryId: id.optional(),
  accountId: id.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});
export type TransactionList = z.infer<typeof transactionList>;

export const voidBody = z.object({ date: dateString.optional(), reason: z.string().trim().max(300).optional() });

export const categoryBody = z.object({ name: z.string().trim().min(1).max(80), type: z.enum(['INCOME', 'EXPENSE']), accountId: id });
export const categoryPatch = z.object({ name: z.string().trim().min(1).max(80).optional(), accountId: id.optional(), isActive: z.boolean().optional() });

// ------------------------------------------------------------------ transfers
export const transferCreate = z.object({
  fromBankAccountId: id,
  toBankAccountId: id,
  transferDate: dateString.optional(),
  amount: positiveAmount,
  feeAmount: nonNegativeAmount.optional(),
  feeAccountId: id.optional(),
  reference: z.string().trim().max(100).optional(),
  description: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencyKey.optional(),
});
export type TransferCreate = z.infer<typeof transferCreate>;

export const transferList = pageQuery.extend({
  bankAccountId: id.optional(),
  status: z.enum(['POSTED', 'VOID']).optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});
export type TransferList = z.infer<typeof transferList>;

// ------------------------------------------------------------------ fixed assets
const assetFields = {
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().max(80).optional(),
  serialNumber: z.string().trim().max(80).optional(),
  location: z.string().trim().max(120).optional(),
  /** In-service date: depreciation starts in this calendar month. */
  purchaseDate: dateString,
  purchaseCost: positiveAmount,
  salvageValue: nonNegativeAmount.optional(),
  usefulLifeMonths: z.coerce.number().int().min(1).max(1200),
  depreciationMethod: z.enum(['STRAIGHT_LINE', 'DECLINING_BALANCE']).optional(),
  assetAccountId: id,
  accumulatedDepAccountId: id.optional(),
  depreciationExpenseAccountId: id.optional(),
  supplierId: id.optional(),
  notes: z.string().trim().max(1000).optional(),
};
export const assetCreate = z.object({
  ...assetFields,
  /** When given, the purchase is posted now: Dr asset account / Cr this bank or cash account. Omit when the cost is already in the ledger (e.g. through a bill). */
  payFromBankAccountId: id.optional(),
  idempotencyKey: idempotencyKey.optional(),
});
export type AssetCreate = z.infer<typeof assetCreate>;

export const assetPatch = z.object({
  name: assetFields.name.optional(),
  category: z.string().trim().max(80).nullable().optional(),
  serialNumber: z.string().trim().max(80).nullable().optional(),
  location: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  // Financial terms: only while nothing has been depreciated yet (enforced by the service).
  purchaseDate: dateString.optional(),
  purchaseCost: positiveAmount.optional(),
  salvageValue: nonNegativeAmount.optional(),
  usefulLifeMonths: z.coerce.number().int().min(1).max(1200).optional(),
  depreciationMethod: z.enum(['STRAIGHT_LINE', 'DECLINING_BALANCE']).optional(),
});

export const assetList = pageQuery.extend({
  status: z.enum(['ACTIVE', 'FULLY_DEPRECIATED', 'DISPOSED']).optional(),
  category: z.string().max(80).optional(),
});

export const depreciationRun = z.object({ period: periodMonth });
export const depreciationPreview = z.object({ period: periodMonth });

export const assetDispose = z.object({
  date: dateString,
  proceeds: nonNegativeAmount.optional(),
  bankAccountId: id.optional(),
  /** Revenue/expense account that receives the gain or loss. Defaults to Other Income / Uncategorized Expense. */
  gainLossAccountId: id.optional(),
  reason: z.string().trim().max(300).optional(),
});
export type AssetDispose = z.infer<typeof assetDispose>;
