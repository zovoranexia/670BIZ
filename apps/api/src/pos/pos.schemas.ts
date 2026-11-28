import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

const money = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/, 'Use a non-negative amount with up to 4 decimals'));
const positiveMoney = money.refine((v) => Number(v) > 0, 'Amount must be greater than zero');
const qty = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/).refine((v) => Number(v) > 0, 'Quantity must be greater than zero'));
const percent = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) <= 100, 'Max 100'));

/** Tender methods a till accepts. (Gateway methods such as STRIPE/PAYPAL belong to the online pay link, not the counter.) */
export const TENDER_METHODS = ['CASH', 'CARD', 'LOCAL_QR', 'E_WALLET', 'BANK_TRANSFER', 'OTHER'] as const;
export const tenderMethod = z.enum(TENDER_METHODS);

// ------------------------------------------------------------------ registers
// No `.default()` in patchable schemas (Zod 4 `.partial()` re-applies defaults).
export const registerBody = z.object({
  name: z.string().trim().min(1).max(80),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/, 'Use letters, digits, - or _ (max 20)'),
  warehouseId: z.string().min(1).nullable().optional(),
  defaultBankAccountId: z.string().min(1).nullable().optional(),
  receiptHeader: z.string().max(500).nullable().optional(),
  receiptFooter: z.string().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});
export const registerPatch = registerBody.partial();
export const registerQuery = pageQuery.extend({ active: z.enum(['true', 'false']).optional() });

// ------------------------------------------------------------------ sessions
export const openSessionBody = z.object({ registerId: z.string().min(1), openingCash: money.default('0'), notes: z.string().max(500).optional() });
export const closeSessionBody = z.object({ countedCash: money, notes: z.string().max(500).optional() });
export const cashMovementBody = z.object({
  type: z.enum(['IN', 'OUT']),
  amount: positiveMoney,
  reason: z.string().trim().min(1).max(200),
  /** Counter account (ledger account id or code). Defaults: other income for IN, uncategorized expense for OUT. */
  accountId: z.string().min(1).optional(),
});
export const sessionQuery = pageQuery.extend({ registerId: z.string().optional(), status: z.enum(['OPEN', 'CLOSED']).optional() });

// ------------------------------------------------------------------ sales
export const saleLine = z.object({
  productId: z.string().min(1).optional(),
  /** Required for open items (no product). Ignored for catalogue items: the product name is used. */
  description: z.string().trim().min(1).max(500).optional(),
  quantity: qty.default('1'),
  /** Honoured only for open items or users with pos:manage; catalogue items are priced by the server. */
  unitPrice: money.optional(),
  discountPercent: percent.default('0'),
  taxRateId: z.string().min(1).optional(),
});
export const tender = z.object({ method: tenderMethod, amount: positiveMoney, bankAccountId: z.string().min(1).optional(), reference: z.string().max(120).optional() });
export const saleBody = z.object({
  sessionId: z.string().min(1),
  /** One per sale attempt (client generates it once per cart): a retry or double click returns the original sale. */
  idempotencyKey: z.string().min(8).max(60).regex(/^[A-Za-z0-9._:-]+$/),
  contactId: z.string().min(1).optional(),
  /** Whole-cart discount, applied on top of each line's own discount. */
  discountPercent: percent.default('0'),
  notes: z.string().max(500).optional(),
  lines: z.array(saleLine).min(1).max(100),
  tenders: z.array(tender).min(1).max(8),
});
export type SaleBody = z.infer<typeof saleBody>;

export const returnBody = z.object({
  sessionId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(60).regex(/^[A-Za-z0-9._:-]+$/),
  reason: z.string().trim().min(1).max(300),
  /** How the customer gets the money back. */
  method: tenderMethod.default('CASH'),
  bankAccountId: z.string().min(1).optional(),
  lines: z.array(z.object({ position: z.number().int().min(1), quantity: qty, restock: z.boolean().default(true) })).min(1).max(100),
});
export type ReturnBody = z.infer<typeof returnBody>;

export const salesQuery = pageQuery.extend({ sessionId: z.string().optional(), registerId: z.string().optional(), from: dateString.optional(), to: dateString.optional() });

// ------------------------------------------------------------------ catalogue + held carts
export const catalogQuery = pageQuery.extend({ registerId: z.string().optional(), categoryId: z.string().optional(), code: z.string().trim().max(80).optional() });

const cartPayload = z.object({}).passthrough().refine((v) => JSON.stringify(v).length <= 60_000, 'Cart is too large');
export const holdBody = z.object({ registerId: z.string().min(1), label: z.string().trim().max(60).optional(), cart: cartPayload });
export const holdQuery = z.object({ registerId: z.string().min(1) });
