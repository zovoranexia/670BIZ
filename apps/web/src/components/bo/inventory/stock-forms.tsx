'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { useInventoryLookups, type Product } from './inventory-shared';
import { ProductCombobox } from './product-combobox';

interface Item {
  key: number;
  product: Product | null;
  quantity: string;
  unitCost: string;
}
const AMOUNT = /^\d+(\.\d{1,4})?$/;
const today = () => new Date().toISOString().slice(0, 10);
let seq = 0;
const blank = (): Item => ({ key: ++seq, product: null, quantity: '', unitCost: '' });

function ItemsEditor({ items, setItems, withCost, costRequired, errors }: { items: Item[]; setItems: (f: (cur: Item[]) => Item[]) => void; withCost: boolean; costRequired?: boolean; errors: Record<number, string> }) {
  const t = useTranslations('bo.inventory.forms');
  const tc = useTranslations('bo.common');
  const patch = (key: number, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...p } : i)));
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-semibold">{t('items')}</legend>
      <ul className="space-y-2">
        {items.map((it, idx) => (
          <li key={it.key} className="grid grid-cols-[1fr_5.5rem_auto] items-start gap-2 sm:grid-cols-[1fr_6rem_7rem_auto]">
            <ProductCombobox
              ariaLabel={`${t('product')} ${idx + 1}`}
              params={{ tracked: 'true' }}
              value={it.product}
              invalid={!!errors[it.key] && !it.product}
              onChange={(p) => patch(it.key, { product: p, ...(p && withCost && !it.unitCost ? { unitCost: Number(p.costPrice) > 0 ? p.costPrice.replace(/\.?0+$/, '') : '' } : {}) })}
              className="col-span-3 sm:col-span-1"
            />
            <Input aria-label={`${tc('fields.quantity')} ${idx + 1}`} placeholder={tc('fields.quantity')} inputMode="decimal" value={it.quantity} onChange={(e) => patch(it.key, { quantity: e.target.value })} className="tabular" aria-invalid={!!errors[it.key] && !AMOUNT.test(it.quantity)} />
            {withCost ? (
              <Input aria-label={`${t('unitCost')} ${idx + 1}`} placeholder={costRequired ? t('unitCost') : t('unitCostOptional')} inputMode="decimal" value={it.unitCost} onChange={(e) => patch(it.key, { unitCost: e.target.value })} className="tabular" aria-invalid={!!errors[it.key] && costRequired && !AMOUNT.test(it.unitCost)} />
            ) : (
              <span className="hidden sm:block" />
            )}
            <Button type="button" variant="ghost" size="icon" className="h-11 w-10" aria-label={`${tc('actions.remove')} ${idx + 1}`} disabled={items.length === 1} onClick={() => setItems((cur) => cur.filter((i) => i.key !== it.key))}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
            {errors[it.key] ? (
              <p role="alert" className="col-span-full -mt-1 text-xs font-medium text-danger">
                {errors[it.key]}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => setItems((cur) => [...cur, blank()])}>
        <Plus className="h-4 w-4" aria-hidden="true" /> {t('addItem')}
      </Button>
    </fieldset>
  );
}

type Mode = 'adjust' | 'opening' | 'transfer';

/** One sheet for the three stock documents: manual adjustment, opening stock and warehouse transfer. */
export function StockActionSheet({ mode, open, onOpenChange }: { mode: Mode; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.inventory.forms');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const lookups = useInventoryLookups(open);
  const warehouses = lookups.data?.warehouses ?? [];
  const [warehouseId, setWarehouseId] = useState('');
  const [toWarehouseId, setToWarehouseId] = useState('');
  const [direction, setDirection] = useState<'IN' | 'OUT' | 'DAMAGE'>('IN');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today());
  const [counter, setCounter] = useState('');
  const [items, setItems] = useState<Item[]>([blank()]);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    if (open) {
      setWarehouseId('');
      setToWarehouseId('');
      setDirection('IN');
      setReason('');
      setDate(today());
      setCounter('');
      setItems([blank()]);
      setErrors({});
      setFieldError(null);
      setServerError(null);
      setKey(crypto.randomUUID());
    }
  }, [open, mode]);
  useEffect(() => {
    if (open && !warehouseId && warehouses.length) setWarehouseId(warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]!.id);
  }, [open, warehouses, warehouseId]);

  const titleKey = mode === 'adjust' ? 'adjustTitle' : mode === 'opening' ? 'openingTitle' : 'transferTitle';
  const save = useApiMutation<void>({
    resource: ['stock', 'products', 'warehouses'],
    silentError: true,
    successMessage: t('done'),
    mutationFn: async () => {
      const lines = items.map((i) => ({ productId: i.product!.id, quantity: i.quantity, ...(mode !== 'transfer' && i.unitCost ? { unitCost: i.unitCost } : {}) }));
      if (mode === 'adjust') await api('/inventory/stock/adjustments', { method: 'POST', body: { warehouseId, direction, reason: reason.trim(), date, idempotencyKey: key, ...(counter ? { counterAccountId: counter } : {}), items: lines.map((l) => (direction === 'IN' ? l : { productId: l.productId, quantity: l.quantity })) } });
      else if (mode === 'opening') await api('/inventory/stock/opening', { method: 'POST', body: { warehouseId, date, idempotencyKey: key, items: lines } });
      else await api('/inventory/stock/transfers', { method: 'POST', body: { fromWarehouseId: warehouseId, toWarehouseId, note: reason.trim() || undefined, idempotencyKey: key, items: lines } });
    },
    onSuccess: () => onOpenChange(false),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    const errs: Record<number, string> = {};
    for (const i of items) {
      if (!i.product) errs[i.key] = t('errors.product');
      else if (!AMOUNT.test(i.quantity) || Number(i.quantity) <= 0) errs[i.key] = t('errors.quantity');
      else if (mode === 'opening' && !AMOUNT.test(i.unitCost)) errs[i.key] = t('errors.unitCost');
      else if (mode === 'adjust' && direction === 'IN' && i.unitCost && !AMOUNT.test(i.unitCost)) errs[i.key] = t('errors.unitCost');
    }
    const ids = items.map((i) => i.product?.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) errs[items[items.length - 1]!.key] = t('errors.duplicate');
    setErrors(errs);
    let fe: string | null = null;
    if (!warehouseId) fe = tc('errors.required');
    else if (mode === 'transfer' && (!toWarehouseId || toWarehouseId === warehouseId)) fe = t('errors.differentWarehouses');
    else if (mode === 'adjust' && reason.trim().length < 2) fe = tc('errors.required');
    setFieldError(fe);
    if (fe || Object.keys(errs).length) return;
    save.mutate(undefined, { onError: (er) => setServerError(message(er)) });
  };

  const accounts = lookups.data?.accounts ?? [];
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t(titleKey)}
      description={t(`${mode}Hint` as 'adjustHint')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="stock-form" disabled={save.isPending}>
            {t('post')}
          </Button>
        </>
      }
    >
      <form id="stock-form" onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        {mode === 'adjust' ? (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">{t('direction')}</legend>
            <div className="flex flex-wrap gap-2">
              {(['IN', 'OUT', 'DAMAGE'] as const).map((d) => (
                <label key={d} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${direction === d ? 'border-brand-primary bg-brand-tint font-semibold' : 'border-border'}`}>
                  <input type="radio" name="direction" className="accent-[rgb(var(--brand-primary))]" checked={direction === d} onChange={() => setDirection(d)} />
                  {t(`direction${d}`)}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="sf-wh">{mode === 'transfer' ? t('fromWarehouse') : t('warehouse')}</Label>
            <Select id="sf-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} aria-invalid={!!fieldError && !warehouseId}>
              <option value="">-</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </div>
          {mode === 'transfer' ? (
            <div>
              <Label htmlFor="sf-to">{t('toWarehouse')}</Label>
              <Select id="sf-to" value={toWarehouseId} onChange={(e) => setToWarehouseId(e.target.value)} aria-invalid={!!fieldError && (!toWarehouseId || toWarehouseId === warehouseId)}>
                <option value="">-</option>
                {warehouses.filter((w) => w.id !== warehouseId).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <div>
              <Label htmlFor="sf-date">{tc('fields.date')}</Label>
              <Input id="sf-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          )}
        </div>
        {fieldError ? (
          <p role="alert" className="text-xs font-medium text-danger">
            {fieldError}
          </p>
        ) : null}
        {mode !== 'opening' ? (
          <div>
            <Label htmlFor="sf-reason">{mode === 'transfer' ? t('note') : t('reason')}</Label>
            {mode === 'transfer' ? <Input id="sf-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /> : <Textarea id="sf-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} aria-invalid={!!fieldError && reason.trim().length < 2} />}
          </div>
        ) : null}
        <ItemsEditor items={items} setItems={setItems} withCost={mode === 'opening' || (mode === 'adjust' && direction === 'IN')} costRequired={mode === 'opening'} errors={errors} />
        {mode === 'adjust' ? (
          <div>
            <Label htmlFor="sf-counter">{t('counterAccount')}</Label>
            <Select id="sf-counter" value={counter} onChange={(e) => setCounter(e.target.value)}>
              <option value="">{t('counterDefault')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">{t('counterHint')}</p>
          </div>
        ) : null}
        {mode === 'opening' ? <p className="text-xs text-muted-foreground">{t('openingLedger')}</p> : null}
        {mode === 'transfer' ? <p className="text-xs text-muted-foreground">{t('transferLedger')}</p> : null}
      </form>
    </FormSheet>
  );
}
