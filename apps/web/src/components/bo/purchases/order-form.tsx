'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import type { Product } from '../inventory/inventory-shared';
import { blankLine, DocLinesEditor, linesPayload, validLine, type DocLine } from './doc-lines';
import { fieldErrors, nz, usePurchasingLookups, type OrderDetail } from './purchases-shared';

const today = () => new Date().toISOString().slice(0, 10);

/** Create / edit a draft purchase order. `initial` pre-fills a new order (supplier and/or a product to reorder). */
export function OrderFormSheet({ open, onOpenChange, order, initial, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; order?: OrderDetail | null; initial?: { supplierId?: string; product?: Product | null }; onSaved?: (id: string) => void }) {
  const t = useTranslations('bo.purchases.orders.form');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const editing = !!order;
  const lookups = usePurchasingLookups('orders', open);
  const [supplierId, setSupplierId] = useState('');
  const [orderDate, setOrderDate] = useState(today());
  const [expectedDate, setExpectedDate] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [reference, setReference] = useState('');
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
    if (order) {
      setSupplierId(order.supplierId);
      setOrderDate(order.orderDate);
      setExpectedDate(order.expectedDate ?? '');
      setWarehouseId(order.warehouseId ?? '');
      setReference(order.reference ?? '');
      setNotes(order.notes ?? '');
      setLines(
        order.lines.map((l) => ({
          ...blankLine(),
          product: l.product ? ({ id: l.product.id, sku: l.product.sku, name: l.product.name, unit: l.product.unit, trackInventory: l.product.trackInventory } as Product) : null,
          description: l.description,
          quantity: String(Number(l.quantity)),
          unitCost: l.unitCost.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''),
          taxRateId: l.taxRateId ?? '',
        })),
      );
    } else {
      setSupplierId(initial?.supplierId ?? '');
      setOrderDate(today());
      setExpectedDate('');
      setWarehouseId('');
      setReference('');
      setNotes('');
      const p = initial?.product;
      setLines([p ? { ...blankLine(), product: p, description: p.name, unitCost: Number(p.costPrice) > 0 ? p.costPrice.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '', taxRateId: p.taxRateId ?? '' } : blankLine()]);
    }
  }, [open, order?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useApiMutation<Record<string, unknown>, { id: string }>({
    resource: ['purchase-orders', 'stock'],
    silentError: true,
    successMessage: editing ? t('updated') : t('created'),
    mutationFn: (b) => (editing ? api<{ id: string }>(`/purchasing/orders/${order!.id}`, { method: 'PATCH', body: b }) : api<{ id: string }>('/purchasing/orders', { method: 'POST', body: b })),
    onSuccess: (o) => {
      onOpenChange(false);
      onSaved?.(o.id);
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    const errs: Record<number, string> = {};
    for (const l of lines) if (!validLine(l)) errs[l.key] = t('lineInvalid');
    const f: Record<string, string> = {};
    if (!supplierId) f.supplierId = tc('errors.required');
    if (!orderDate) f.orderDate = tc('errors.invalidDate');
    if (expectedDate && orderDate && expectedDate < orderDate) f.expectedDate = t('expectedBeforeOrder');
    setErrors(errs);
    setFe(f);
    if (Object.keys(errs).length || Object.keys(f).length) return;
    save.mutate(
      { supplierId, orderDate, expectedDate: nz(expectedDate), warehouseId: nz(warehouseId), reference: nz(reference), notes: nz(notes), lines: linesPayload(lines, false) },
      {
        onError: (er) => {
          const server = fieldErrors(er);
          if (Object.keys(server).length) setFe(server);
          setServerError(message(er));
        },
      },
    );
  };

  const l = lookups.data;
  const cur = l?.currency ?? 'USD';
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={editing ? t('editTitle', { number: order!.number }) : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="order-form" disabled={save.isPending}>
            {t('saveDraft')}
          </Button>
        </>
      }
    >
      <form id="order-form" onSubmit={submit} noValidate className="space-y-5">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="po-supplier">{tc('fields.supplier')}</Label>
            <Select id="po-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} aria-invalid={!!fe.supplierId} aria-describedby={fe.supplierId ? 'po-supplier-err' : undefined}>
              <option value="">{t('chooseSupplier')}</option>
              {(l?.suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            {fe.supplierId ? (
              <p id="po-supplier-err" role="alert" className="mt-1 text-xs font-medium text-danger">
                {fe.supplierId}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="po-wh">{t('warehouse')}</Label>
            <Select id="po-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">{t('defaultWarehouse')}</option>
              {(l?.warehouses ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="po-date">{t('orderDate')}</Label>
            <Input id="po-date" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} aria-invalid={!!fe.orderDate} />
          </div>
          <div>
            <Label htmlFor="po-expected">{t('expectedDate')}</Label>
            <Input id="po-expected" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} aria-invalid={!!fe.expectedDate} />
            {fe.expectedDate ? (
              <p role="alert" className="mt-1 text-xs font-medium text-danger">
                {fe.expectedDate}
              </p>
            ) : null}
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="po-ref">{tc('fields.reference')}</Label>
            <Input id="po-ref" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
          </div>
        </div>
        <DocLinesEditor lines={lines} setLines={setLines} lookups={l} currency={cur} errors={errors} />
        <div>
          <Label htmlFor="po-notes">{tc('fields.notes')}</Label>
          <Textarea id="po-notes" value={notes} maxLength={2000} rows={3} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </form>
    </FormSheet>
  );
}
