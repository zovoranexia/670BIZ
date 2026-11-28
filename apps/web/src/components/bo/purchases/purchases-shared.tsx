'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { FormSheet, StatusBadge, boKey } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Label, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';

export interface PurchasingLookups {
  currency: string;
  defaultPaymentTermsDays: number;
  suppliers: { id: string; name: string; code: string | null; email: string | null; paymentTermsDays: number | null }[];
  taxRates: { id: string; name: string; ratePercent: string; isDefault: boolean }[];
  warehouses: { id: string; name: string; code: string; isDefault: boolean }[];
  expenseAccounts: { id: string; code: string; name: string; type: 'EXPENSE' | 'ASSET'; systemKey: string | null }[];
  bankAccounts: { id: string; name: string; type: string; currencyCode: string; isDefault: boolean }[];
}

/** Supplier / tax / warehouse / account pickers. Orders and bills use separate endpoints because they need different permissions. */
export function usePurchasingLookups(kind: 'orders' | 'bills', enabled = true) {
  return useQuery({ queryKey: boKey('purchasing-lookups', kind), queryFn: () => api<PurchasingLookups>(`/purchasing/${kind}/lookups`), enabled, staleTime: 60_000 });
}

export type PoStatus = 'DRAFT' | 'SENT' | 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'BILLED' | 'CLOSED' | 'CANCELLED';
export type BillStatus = 'DRAFT' | 'OPEN' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'VOID';

export interface OrderRow {
  id: string;
  number: string;
  status: PoStatus;
  orderDate: string;
  expectedDate: string | null;
  total: string;
  currencyCode: string;
  reference: string | null;
  lineCount: number;
  supplier: { id: string; name: string };
}
export interface OrderLine {
  id: string;
  position: number;
  productId: string | null;
  description: string;
  quantity: string;
  receivedQuantity: string;
  unitCost: string;
  taxRateId: string | null;
  taxPercent: string;
  lineSubtotal: string;
  lineTax: string;
  lineTotal: string;
  product: { id: string; sku: string; name: string; unit: string; trackInventory: boolean } | null;
}
export interface Receipt {
  at: string;
  userId: string | null;
  receiptKey: string;
  warehouseId: string | null;
  date: string;
  notes: string | null;
  lines: { lineId: string; description: string; quantity: string; unitCost: string; stocked: boolean }[];
}
export interface OrderDetail extends OrderRow {
  supplierId: string;
  warehouseId: string | null;
  notes: string | null;
  subtotal: string;
  taxTotal: string;
  approvedAt: string | null;
  lines: OrderLine[];
  supplier: { id: string; name: string; email: string | null; code: string | null; phone: string | null };
  warehouse: { id: string; name: string; code: string } | null;
  bills: { id: string; number: string; status: BillStatus; billDate: string; dueDate: string; total: string; balanceDue: string }[];
  receipts: Receipt[];
  emailQueued?: boolean;
}

export interface BillRow {
  id: string;
  number: string;
  supplierInvoiceNumber: string | null;
  status: Exclude<BillStatus, 'OVERDUE'>;
  effectiveStatus: BillStatus;
  daysOverdue: number;
  billDate: string;
  dueDate: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  currencyCode: string;
  purchaseOrderId: string | null;
  supplier: { id: string; name: string };
}
export interface BillLine {
  id: string;
  position: number;
  productId: string | null;
  accountId: string;
  description: string;
  quantity: string;
  unitCost: string;
  taxRateId: string | null;
  taxPercent: string;
  lineSubtotal: string;
  lineTax: string;
  lineTotal: string;
  account: { id: string; code: string; name: string };
  product: { id: string; sku: string; name: string; trackInventory: boolean } | null;
}
export interface BillDetail extends BillRow {
  supplierId: string;
  subtotal: string;
  taxTotal: string;
  notes: string | null;
  journalEntryId: string | null;
  journalEntry: { id: string; entryNumber: string } | null;
  canReceiveStock: boolean;
  lines: BillLine[];
  supplier: { id: string; name: string; email: string | null; code: string | null; paymentTermsDays: number | null };
  purchaseOrder: { id: string; number: string; status: PoStatus } | null;
  allocations: { id: string; amount: string; payment: { id: string; number: string; method: string; paymentDate: string; status: string; reference: string | null } }[];
}
export interface PaymentRow {
  id: string;
  number: string;
  method: string;
  status: string;
  paymentDate: string;
  amount: string;
  currencyCode: string;
  reference: string | null;
  contact: { id: string; name: string } | null;
  bankAccount: { id: string; name: string } | null;
  allocations: { billId: string | null; amount: string }[];
}

export const PAYMENT_METHODS = ['BANK_TRANSFER', 'CASH', 'CARD', 'E_WALLET', 'CHEQUE', 'OTHER'] as const;

/** Translated status badge for purchase orders and bills (colour is never the only signal). */
export function DocStatus({ kind, status }: { kind: 'po' | 'bill'; status: string }) {
  const t = useTranslations('bo.purchases.status');
  const label = (kind === 'po' ? t(`po.${status}` as 'po.DRAFT') : t(`bill.${status}` as 'bill.DRAFT')) as string;
  return <StatusBadge status={status} label={label} />;
}

/** Asks for a reason (void / cancel flows) in a small slide-over, then calls `onSubmit`. */
export function ReasonSheet({ open, onOpenChange, title, description, confirmLabel, busy, error, onSubmit }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; confirmLabel: string; busy?: boolean; error?: string | null; onSubmit: (reason: string) => void }) {
  const t = useTranslations('bo.purchases.reason');
  const tc = useTranslations('bo.common');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setReason('');
      setTouched(false);
    }
  }, [open]);
  const invalid = reason.trim().length < 2;
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button variant="danger" type="submit" form="reason-form" disabled={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        id="reason-form"
        noValidate
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid) onSubmit(reason.trim());
        }}
      >
        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <Label htmlFor="reason-text">{t('label')}</Label>
        <Textarea id="reason-text" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300} aria-invalid={touched && invalid} aria-describedby={touched && invalid ? 'reason-err' : undefined} />
        {touched && invalid ? (
          <p id="reason-err" role="alert" className="text-xs font-medium text-danger">
            {t('required')}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

export { fieldErrors } from '../inventory/inventory-shared';
export const nz = (v: string): string | null => (v.trim() === '' ? null : v.trim());
