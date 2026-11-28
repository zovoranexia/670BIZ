'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { FormSheet, boKey, useApiMutation, useCan, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select, Textarea } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';
import type { Product } from '../inventory/inventory-shared';
import { blankLine, DocLinesEditor, linesPayload, validLine, type DocLine } from './doc-lines';
import { fieldErrors, nz, usePurchasingLookups, type BillDetail } from './purchases-shared';

const today = () => new Date().toISOString().slice(0, 10);
const trim = (v: string) => v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

/** Create / edit a draft bill; "save and post" posts it to the ledger in the same step. */
export function BillFormSheet({ open, onOpenChange, bill, initial, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; bill?: BillDetail | null; initial?: { supplierId?: string }; onSaved?: (id: string) => void }) {
  const t = useTranslations('bo.purchases.bills.form');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const canPost = useCan('bill:update');
  const qc = useQueryClient();
  const editing = !!bill;
  const lookups = usePurchasingLookups('bills', open);
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DocLine[]>([blankLine()]);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [fe, setFe] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    setErrors({});
    setFe({});
    if (bill) {
      setSupplierId(bill.supplierId);
      setInvoiceNo(bill.supplierInvoiceNumber ?? '');
      setBillDate(bill.billDate);
      setDueDate(bill.dueDate);
      setNotes(bill.notes ?? '');
      setLines(
        bill.lines.map((l) => ({
          ...blankLine(),
          product: l.product ? ({ id: l.product.id, sku: l.product.sku, name: l.product.name, unit: '', trackInventory: l.product.trackInventory } as Product) : null,
          description: l.description,
          quantity: trim(l.quantity),
          unitCost: trim(l.unitCost),
          taxRateId: l.taxRateId ?? '',
          accountId: l.product?.trackInventory ? '' : l.accountId,
        })),
      );
    } else {
      setSupplierId(initial?.supplierId ?? '');
      setInvoiceNo('');
      setBillDate(today());
      setDueDate('');
      setNotes('');
      setLines([blankLine()]);
    }
    setWarehouseId('');
  }, [open, bill?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useApiMutation<{ body: Record<string, unknown>; postAfter?: { warehouseId?: string } }, { id: string }>({
    resource: ['bills', 'purchase-orders', 'stock', 'products'],
    silentError: true,
    successMessage: (_r, v) => (v.body.post || v.postAfter ? t('posted') : editing ? t('updated') : t('created')),
    mutationFn: async ({ body, postAfter }) => {
      if (!editing) return api<{ id: string }>('/purchasing/bills', { method: 'POST', body });
      const saved = await api<{ id: string }>(`/purchasing/bills/${bill!.id}`, { method: 'PATCH', body });
      if (!postAfter) return saved;
      // Editing then posting is two calls (PATCH keeps the draft rules, POST posts it), kept inside one mutation so a failed
      // post is reported in this sheet (which stays open) and the cache is refreshed after either outcome.
      try {
        return await api<{ id: string }>(`/purchasing/bills/${saved.id}/post`, { method: 'POST', body: postAfter.warehouseId ? { warehouseId: postAfter.warehouseId } : {} });
      } catch (e) {
        await qc.invalidateQueries({ queryKey: boKey('bills') });
        throw e;
      }
    },
    onSuccess: (b) => {
      onOpenChange(false);
      onSaved?.(b.id);
    },
  });

  const submit = async (post: boolean) => {
    setServerError(null);
    const errs: Record<number, string> = {};
    for (const l of lines) if (!validLine(l)) errs[l.key] = t('lineInvalid');
    const f: Record<string, string> = {};
    if (!supplierId) f.supplierId = tc('errors.required');
    if (!billDate) f.billDate = tc('errors.invalidDate');
    if (dueDate && billDate && dueDate < billDate) f.dueDate = t('dueBeforeBill');
    setErrors(errs);
    setFe(f);
    if (Object.keys(errs).length || Object.keys(f).length) return;
    const body: Record<string, unknown> = { supplierId, supplierInvoiceNumber: nz(invoiceNo), billDate, notes: nz(notes), lines: linesPayload(lines, true), ...(dueDate ? { dueDate } : {}) };
    if (editing) {
      if (!dueDate) body.dueDate = bill!.dueDate;
    } else if (post) {
      body.post = true;
      if (warehouseId) body.warehouseId = warehouseId;
    }
    save.mutate(
      { body, ...(editing && post ? { postAfter: { warehouseId: warehouseId || undefined } } : {}) },
      {
        onError: (er) => {
          const server = fieldErrors(er);
          if (er instanceof ApiError && er.code === 'DUPLICATE_SUPPLIER_INVOICE') setFe({ supplierInvoiceNumber: er.message });
          else if (Object.keys(server).length) setFe(server);
          setServerError(er instanceof ApiError && er.message && er.code !== 'VALIDATION_ERROR' ? er.message : message(er));
        },
      },
    );
  };

  const l = lookups.data;
  const cur = l?.currency ?? 'USD';
  const hasTracked = lines.some((x) => x.product?.trackInventory);
  const supplier = l?.suppliers.find((s) => s.id === supplierId);

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={editing ? t('editTitle', { number: bill!.number.startsWith('DRAFT') ? t('draft') : bill!.number }) : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button variant="outline" disabled={save.isPending} onClick={() => void submit(false)}>
            {t('saveDraft')}
          </Button>
          {canPost ? (
            <Button disabled={save.isPending} onClick={() => void submit(true)}>
              {t('saveAndPost')}
            </Button>
          ) : null}
        </>
      }
    >
      <form
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
      >
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="bl-supplier">{tc('fields.supplier')}</Label>
            <Select id="bl-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={!!bill?.purchaseOrderId} aria-invalid={!!fe.supplierId}>
              <option value="">{t('chooseSupplier')}</option>
              {(l?.suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            {fe.supplierId ? (
              <p role="alert" className="mt-1 text-xs font-medium text-danger">
                {fe.supplierId}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="bl-inv">{t('supplierInvoice')}</Label>
            <Input id="bl-inv" value={invoiceNo} maxLength={80} onChange={(e) => setInvoiceNo(e.target.value)} aria-invalid={!!fe.supplierInvoiceNumber} />
            {fe.supplierInvoiceNumber ? (
              <p role="alert" className="mt-1 text-xs font-medium text-danger">
                {fe.supplierInvoiceNumber}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="bl-date">{t('billDate')}</Label>
            <Input id="bl-date" type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} aria-invalid={!!fe.billDate} />
          </div>
          <div>
            <Label htmlFor="bl-due">{tc('fields.dueDate')}</Label>
            <Input id="bl-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} aria-invalid={!!fe.dueDate} aria-describedby="bl-due-hint" />
            <p id="bl-due-hint" className={`mt-1 text-xs ${fe.dueDate ? 'font-medium text-danger' : 'text-muted-foreground'}`} role={fe.dueDate ? 'alert' : undefined}>
              {fe.dueDate ?? t('dueHint', { days: supplier?.paymentTermsDays ?? l?.defaultPaymentTermsDays ?? 0 })}
            </p>
          </div>
        </div>
        <DocLinesEditor lines={lines} setLines={setLines} lookups={l} currency={cur} errors={errors} withAccount />
        {hasTracked && !bill?.purchaseOrderId ? (
          <div className="rounded-xl border border-border bg-surface-sunken p-3">
            <Label htmlFor="bl-wh">{t('receiveInto')}</Label>
            <Select id="bl-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">{t('defaultWarehouse')}</option>
              {(l?.warehouses ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">{t('receiveIntoHint')}</p>
          </div>
        ) : null}
        <div>
          <Label htmlFor="bl-notes">{tc('fields.notes')}</Label>
          <Textarea id="bl-notes" value={notes} maxLength={2000} rows={3} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </form>
    </FormSheet>
  );
}
