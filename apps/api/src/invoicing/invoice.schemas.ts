import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

const money = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/, 'Use a non-negative amount with up to 4 decimals'));
const qty = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/).refine((v) => Number(v) > 0, 'Quantity must be greater than zero'));
const percent = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) <= 100, 'Max 100'));

export const lineSchema = z.object({
  productId: z.string().optional(),
  description: z.string().trim().min(1).max(500),
  quantity: qty.default('1'),
  unit: z.string().max(20).optional(),
  unitPrice: money,
  discountPercent: percent.default('0'),
  taxRateId: z.string().optional(),
  accountId: z.string().optional(),
});
export type LineDto = z.infer<typeof lineSchema>;

export const invoiceBody = z.object({
  contactId: z.string().min(1),
  issueDate: dateString.optional(),
  dueDate: dateString.optional(),
  currencyCode: z.string().length(3).optional(),
  reference: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  // NOTE: no .default() here. Zod 4's .partial() re-applies defaults, which would silently reset
  // shipping on every PATCH. Defaults are applied in the service (create path) instead.
  shippingAmount: money.optional(),
  lines: z.array(lineSchema).min(1).max(200),
  /** Issue (post to ledger, create pay link) immediately instead of saving a draft. */
  issue: z.boolean().default(false),
});
export type InvoiceDto = z.infer<typeof invoiceBody>;
export const invoicePatch = invoiceBody.omit({ issue: true, contactId: true }).partial();

export const invoiceQuery = pageQuery.extend({
  status: z.enum(['DRAFT', 'SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID']).optional(),
  contactId: z.string().optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});

export const voidBody = z.object({ reason: z.string().trim().min(3).max(300) });

export const paymentBody = z.object({
  amount: money.refine((v) => Number(v) > 0, 'Amount must be greater than zero'),
  method: z.enum(['CASH', 'BANK_TRANSFER', 'CARD', 'STRIPE', 'PAYPAL', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'OTHER']),
  bankAccountId: z.string().min(1),
  date: dateString.optional(),
  reference: z.string().max(120).optional(),
  idempotencyKey: z.string().min(8).max(80).optional(),
});
export type PaymentDto = z.infer<typeof paymentBody>;

export const quoteBody = z.object({
  contactId: z.string().min(1),
  issueDate: dateString.optional(),
  expiryDate: dateString.optional(),
  currencyCode: z.string().length(3).optional(),
  reference: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  lines: z.array(lineSchema).min(1).max(200),
});
export const quotePatch = quoteBody.omit({ contactId: true }).partial();

export const creditNoteBody = z.object({
  contactId: z.string().min(1),
  invoiceId: z.string().optional(),
  reason: z.string().max(300).optional(),
  lines: z.array(lineSchema).min(1).max(200),
});
export const applyCreditBody = z.object({ invoiceId: z.string().min(1), amount: money.refine((v) => Number(v) > 0) });

export const recurringBody = z.object({
  name: z.string().trim().min(1).max(120),
  contactId: z.string().min(1),
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUALLY', 'YEARLY']).default('MONTHLY'),
  intervalCount: z.number().int().min(1).max(24).default(1),
  startDate: dateString,
  endDate: dateString.optional(),
  maxOccurrences: z.number().int().min(1).optional(),
  daysUntilDue: z.number().int().min(0).max(365).default(14),
  autoSend: z.boolean().default(true),
  currencyCode: z.string().length(3).optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  lines: z.array(lineSchema.pick({ productId: true, description: true, quantity: true, unitPrice: true, discountPercent: true, taxRateId: true })).min(1).max(100),
});

const paymentMethodEnum = z.enum(['CASH', 'BANK_TRANSFER', 'CARD', 'STRIPE', 'PAYPAL', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'CREDIT_NOTE', 'OTHER']);

export const paymentQuery = pageQuery.extend({
  direction: z.enum(['INBOUND', 'OUTBOUND']).optional(),
  method: paymentMethodEnum.optional(),
  status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOID']).optional(),
  contactId: z.string().optional(),
  invoiceId: z.string().optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});

export const creditNoteQuery = pageQuery.extend({
  status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_APPLIED', 'APPLIED', 'VOID']).optional(),
  contactId: z.string().optional(),
  invoiceId: z.string().optional(),
});

/** Cash refund of the unapplied balance of an issued credit note (Dr AR / Cr bank). */
export const creditRefundBody = z.object({
  amount: money.refine((v) => Number(v) > 0, 'Amount must be greater than zero'),
  bankAccountId: z.string().min(1),
  method: z.enum(['CASH', 'BANK_TRANSFER', 'CARD', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'OTHER']).default('BANK_TRANSFER'),
  reference: z.string().max(120).optional(),
});

/** No `.default()` anywhere: Zod 4's `.partial()` would re-apply them on every PATCH. */
export const recurringPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUALLY', 'YEARLY']).optional(),
  intervalCount: z.number().int().min(1).max(24).optional(),
  nextRunDate: dateString.optional(),
  endDate: dateString.nullable().optional(),
  maxOccurrences: z.number().int().min(1).nullable().optional(),
  daysUntilDue: z.number().int().min(0).max(365).optional(),
  autoSend: z.boolean().optional(),
  notes: z.string().max(2000).optional(),
  terms: z.string().max(2000).optional(),
  lines: recurringBody.shape.lines.optional(),
});

export const salesStatsQuery = z.object({ contactId: z.string().optional(), from: dateString.optional(), to: dateString.optional() });
