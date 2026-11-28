'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { FormSheet, boKey, useApiMutation, useErrorMessage, type Paged } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { formatDate, formatMoney } from '@/lib/format';
import { ApiError, api } from '@/lib/http';
import { parseScaled, scaledToString } from './money';
import { DocStatus, PAYMENT_METHODS, usePurchasingLookups, type BillRow } from './purchases-shared';

const today = () => new Date().toISOString().slice(0, 10);
const trim = (v: string) => v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

/** Record one payment against one or many open bills of a supplier (no overpayment: amounts are capped at each balance). */
export function PaymentSheet({ open, onOpenChange, supplierId: presetSupplier, billId: presetBill }: { open: boolean; onOpenChange: (o: boolean) => void; supplierId?: string; billId?: string }) {
  const t = useTranslations('bo.purchases.payment');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const message = useErrorMessage();
  const lookups = usePurchasingLookups('bills', open);
  const [supplierId, setSupplierId] = useState('');
  const [bankAccountId, setBankAccountId] = useState('');
  const [method, setMethod] = useState<(typeof PAYMENT_METHODS)[number]>('BANK_TRANSFER');
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [lineErr, setLineErr] = useState<Record<string, string>>({});
  const [fe, setFe] = useState<Record<string, string>>({});
  const [key, setKey] = useState(() => crypto.randomUUID());
  const cur = lookups.data?.currency ?? 'USD';

  useEffect(() => {
    if (!open) return;
    setSupplierId(presetSupplier ?? '');
    setMethod('BANK_TRANSFER');
    setDate(today());
    setReference('');
    setPicked({});
    setError(null);
    setLineErr({});
    setFe({});
    setKey(crypto.randomUUID());
  }, [open, presetSupplier, presetBill]);
  useEffect(() => {
    if (open && !bankAccountId && lookups.data?.bankAccounts.length) setBankAccountId((lookups.data.bankAccounts.find((b) => b.isDefault) ?? lookups.data.bankAccounts[0]!).id);
  }, [open, lookups.data, bankAccountId]);

  const bills = useQuery({
    queryKey: boKey('bills', 'open', supplierId),
    queryFn: () => api<Paged<BillRow>>(`/purchasing/bills?supplierId=${supplierId}&open=true&pageSize=100&sort=dueDate:asc`),
    enabled: open && !!supplierId,
  });
  const open_ = useMemo(() => bills.data?.items ?? [], [bills.data]);
  // Preselect the bill the dialog was opened from, with its full balance.
  useEffect(() => {
    if (presetBill && open_.length) {
      const b = open_.find((x) => x.id === presetBill);
      if (b) setPicked((cur0) => (cur0[b.id] !== undefined ? cur0 : { [b.id]: trim(b.balanceDue) }));
    }
  }, [presetBill, open_]);

  const total = Object.values(picked).reduce((s, v) => s + (parseScaled(v) ?? 0n), 0n);
  const pay = useApiMutation<void>({
    resource: ['bills', 'payments', 'purchase-orders', 'suppliers'],
    silentError: true,
    successMessage: t('recorded'),
    mutationFn: async () => {
      const allocations = Object.entries(picked).filter(([, v]) => v.trim() !== '').map(([billId, amount]) => ({ billId, amount }));
      await api('/purchasing/payments', { method: 'POST', body: { supplierId, bankAccountId, method, date, idempotencyKey: key, ...(reference.trim() ? { reference: reference.trim() } : {}), allocations } });
    },
    onSuccess: () => onOpenChange(false),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const errs: Record<string, string> = {};
    const f: Record<string, string> = {};
    if (!supplierId) f.supplier = tc('errors.required');
    if (!bankAccountId) f.bank = tc('errors.required');
    for (const [id, v] of Object.entries(picked)) {
      if (v.trim() === '') continue;
      const n = parseScaled(v);
      const bill = open_.find((b) => b.id === id);
      if (n === null || n <= 0n) errs[id] = tc('errors.invalidAmount');
      else if (bill && n > (parseScaled(bill.balanceDue) ?? 0n)) errs[id] = t('exceeds', { balance: formatMoney(bill.balanceDue, cur) });
    }
    setLineErr(errs);
    setFe(f);
    if (Object.keys(errs).length || Object.keys(f).length) return;
    if (total <= 0n) return setError(t('nothingSelected'));
    pay.mutate(undefined, { onError: (er) => setError(er instanceof ApiError && er.message && er.code !== 'VALIDATION_ERROR' ? er.message : message(er)) });
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t('title')}
      description={t('description')}
      footer={
        <>
          <span className="mr-auto text-sm" aria-live="polite">
            {t('total')}: <strong className="tabular">{formatMoney(scaledToString(total), cur)}</strong>
          </span>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="payment-form" disabled={pay.isPending}>
            {t('record')}
          </Button>
        </>
      }
    >
      <form id="payment-form" onSubmit={submit} noValidate className="space-y-4">
        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="pay-supplier">{tc('fields.supplier')}</Label>
            <Select id="pay-supplier" value={supplierId} onChange={(e) => (setSupplierId(e.target.value), setPicked({}))} disabled={!!presetSupplier} aria-invalid={!!fe.supplier}>
              <option value="">{t('chooseSupplier')}</option>
              {(lookups.data?.suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="pay-bank">{t('account')}</Label>
            <Select id="pay-bank" value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} aria-invalid={!!fe.bank}>
              <option value="">-</option>
              {(lookups.data?.bankAccounts ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="pay-method">{t('method')}</Label>
            <Select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`methods.${m}`)}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="pay-date">{tc('fields.date')}</Label>
            <Input id="pay-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="pay-ref">{tc('fields.reference')}</Label>
            <Input id="pay-ref" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
          </div>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">{t('openBills')}</legend>
          {!supplierId ? (
            <p className="text-sm text-muted-foreground">{t('pickSupplier')}</p>
          ) : bills.isLoading ? (
            <p className="text-sm text-muted-foreground">{tc('table.loading')}</p>
          ) : open_.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{t('noOpenBills')}</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {open_.map((b) => {
                const on = picked[b.id] !== undefined;
                return (
                  <li key={b.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 px-3 py-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]"
                      aria-label={`${t('select')} ${b.number}`}
                      checked={on}
                      onChange={(e) =>
                        setPicked((cur0) => {
                          const next = { ...cur0 };
                          if (e.target.checked) next[b.id] = trim(b.balanceDue);
                          else delete next[b.id];
                          return next;
                        })
                      }
                    />
                    <span>
                      <span className="font-semibold">{b.number}</span> <DocStatus kind="bill" status={b.effectiveStatus} />
                      <span className="block text-xs text-muted-foreground">
                        {b.supplierInvoiceNumber ? `${b.supplierInvoiceNumber} · ` : ''}
                        {t('due', { date: formatDate(b.dueDate, locale) })} · {t('balance', { amount: formatMoney(b.balanceDue, cur) })}
                      </span>
                    </span>
                    <span className="text-right">
                      <Input
                        aria-label={`${t('amountFor')} ${b.number}`}
                        inputMode="decimal"
                        disabled={!on}
                        value={picked[b.id] ?? ''}
                        onChange={(e) => setPicked((cur0) => ({ ...cur0, [b.id]: e.target.value }))}
                        className="tabular h-9 w-28 text-right"
                        aria-invalid={!!lineErr[b.id]}
                      />
                      {lineErr[b.id] ? (
                        <span role="alert" className="mt-1 block text-xs text-danger">
                          {lineErr[b.id]}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>
      </form>
    </FormSheet>
  );
}
