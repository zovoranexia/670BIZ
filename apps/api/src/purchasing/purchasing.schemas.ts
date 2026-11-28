import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';
import { amount, boolQuery, id, positiveAmount } from '../inventory/shared.js';

const text = (max: number) => z.string().trim().max(max);

// ------------------------------------------------------------------ purchase orders
const poLine = z
  .object({
    productId: id.nullable().optional(),
    description: text(300).optional(),
    quantity: positiveAmount,
    unitCost: amount,
    /** undefined = the product's default tax rate; null = no tax. */
    taxRateId: id.nullable().optional(),
  })
  .refine((l) => !!l.productId || !!l.description?.trim(), { message: 'Describe the line or choose a product', path: ['description'] });
export type PoLineInput = z.infer<typeof poLine>;

const poFields = {
  supplierId: id,
  orderDate: dateString,
  expectedDate: dateString.nullable().optional(),
  warehouseId: id.nullable().optional(),
  reference: text(120).nullable().optional(),
  notes: text(2000).nullable().optional(),
  lines: z.array(poLine).min(1).max(200),
};
export const poCreate = z.object({ ...poFields, orderDate: poFields.orderDate.optional() });
export const poPatch = z.object(poFields).partial();
export const poListQuery = pageQuery.extend({
  status: z.enum(['DRAFT', 'SENT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED', 'CLOSED', 'CANCELLED']).optional(),
  supplierId: id.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  sort: z.string().max(40).optional(),
});
export const sendBody = z.object({ email: z.boolean().optional(), message: text(1000).optional() });
export const receiveBody = z.object({
  warehouseId: id.optional(),
  date: dateString.optional(),
  /** Client-generated key: replaying the same receipt (double click, retry) never receives twice. */
  receiptKey: z.string().trim().min(8).max(80).optional(),
  notes: text(300).optional(),
  lines: z.array(z.object({ lineId: id, quantity: positiveAmount })).min(1).max(200),
});
export const convertBody = z.object({
  billDate: dateString.optional(),
  dueDate: dateString.optional(),
  supplierInvoiceNumber: text(80).optional(),
  basis: z.enum(['AUTO', 'RECEIVED', 'ORDERED']).optional(),
});

// ------------------------------------------------------------------ bills
const billLine = z.object({
  productId: id.nullable().optional(),
  accountId: id.nullable().optional(),
  description: text(300).optional(),
  quantity: positiveAmount.optional(),
  unitCost: amount,
  taxRateId: id.nullable().optional(),
});
export type BillLineInput = z.infer<typeof billLine>;

const billFields = {
  supplierId: id,
  supplierInvoiceNumber: text(80).nullable().optional(),
  purchaseOrderId: id.nullable().optional(),
  billDate: dateString,
  dueDate: dateString,
  notes: text(2000).nullable().optional(),
  lines: z.array(billLine).min(1).max(200),
};
export const billCreate = z.object({ ...billFields, billDate: billFields.billDate.optional(), dueDate: billFields.dueDate.optional(), post: z.boolean().optional(), warehouseId: id.optional() });
export const billPatch = z.object({ ...billFields }).omit({ purchaseOrderId: true }).partial();
export const billPostBody = z.object({ warehouseId: id.optional() });
export const voidBody = z.object({ reason: text(300).min(2) });
export const billListQuery = pageQuery.extend({
  status: z.enum(['DRAFT', 'OPEN', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID']).optional(),
  supplierId: id.optional(),
  purchaseOrderId: id.optional(),
  /** Bills that still have a balance to pay (OPEN or PARTIALLY_PAID, overdue or not). */
  open: boolQuery.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  sort: z.string().max(40).optional(),
});
export const agingQuery = z.object({ asOf: dateString.optional() });

// ------------------------------------------------------------------ payments
export const paymentBody = z.object({
  supplierId: id,
  bankAccountId: id,
  method: z.enum(['CASH', 'BANK_TRANSFER', 'CARD', 'E_WALLET', 'CHEQUE', 'OTHER']),
  date: dateString.optional(),
  reference: text(120).optional(),
  notes: text(500).optional(),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
  allocations: z.array(z.object({ billId: id, amount: positiveAmount })).min(1).max(100),
});
export const paymentListQuery = pageQuery.extend({ supplierId: id.optional(), billId: id.optional(), from: dateString.optional(), to: dateString.optional() });

// ------------------------------------------------------------------ suppliers
export const supplierListQuery = pageQuery.extend({
  status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']).optional(),
  owing: boolQuery.optional(),
});
