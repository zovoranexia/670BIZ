'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { boKey, ErrorState, Skeleton, useApiMutation, useErrorMessage } from '@/components/bo';
import { formatDate, formatMoney } from '@/lib/format';
import { parseScaled, scaledOrZero, scaledToString } from '../sales/money';
import { PosDialog } from './pos-ui';
import { newSaleKey, TENDER_METHODS, trim4, type TenderMethod } from './pos-shared';
import type { PayAccount } from './pay-dialog';

interface SaleRow {
  id: string;
  number: string;
  status: string;
  createdAt: string;
  total: string;
  amountCredited: string;
  currencyCode: string;
  isWalkIn: boolean;
  contact: { name: string };
}
interface SaleDetail {
  id: string;
  number: string;
  currencyCode: string;
  total: string;
  amountPaid: string;
  lines: { position: number; description: string; quantity: string; unitPrice: string; lineTotal: string; returnedQuantity: string }[];
  payments: { method: string }[];
}
export interface ReturnResult {
  id: string;
  number: string;
  total: string;
  currencyCode: string;
}

/** Find a POS sale and return some or all of it: a credit note plus a refund from the open shift. */
export function ReturnsDialog({
  open,
  onOpenChange,
  sessionId,
  accounts,
  locale,
  onReturned,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessionId: string;
  accounts: PayAccount[];
  locale: string;
  onReturned: (r: ReturnResult) => void;
}) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [saleId, setSaleId] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [restock, setRestock] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<TenderMethod>('CASH');
  const [bank, setBank] = useState('');
  const [err, setErr] = useState('');
  const key = useRef(newSaleKey());

  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);
  useEffect(() => {
    if (open) {
      setQ('');
      setSaleId(null);
    }
  }, [open]);
  useEffect(() => {
    key.current = newSaleKey();
    setQty({});
    setRestock({});
    setReason('');
    setMethod('CASH');
    setBank('');
    setErr('');
  }, [saleId]);

  const list = useQuery({ queryKey: boKey('pos-sales', debounced), queryFn: () => api<{ items: SaleRow[] }>(`/pos/sales?pageSize=15${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`), enabled: open && !saleId });
  const detail = useQuery({ queryKey: boKey('pos-sales', 'one', saleId), queryFn: () => api<SaleDetail>(`/pos/sales/${saleId}`), enabled: open && !!saleId });

  const estimate = useMemo(() => {
    let sum = 0n;
    for (const l of detail.data?.lines ?? []) {
      const sold = scaledOrZero(l.quantity);
      const q1 = parseScaled(qty[l.position] ?? '0') ?? 0n;
      if (sold > 0n) sum += (scaledOrZero(l.lineTotal) * q1) / sold;
    }
    return sum;
  }, [detail.data, qty]);

  const ret = useApiMutation<void, ReturnResult>({
    resource: ['pos-sessions', 'pos-session', 'pos-sales', 'invoices', 'sales-stats', 'payments', 'credit-notes'],
    silentError: true,
    mutationFn: () =>
      api<ReturnResult>(`/pos/sales/${saleId}/return`, {
        method: 'POST',
        body: {
          sessionId,
          idempotencyKey: key.current,
          reason: reason.trim(),
          method,
          ...(method !== 'CASH' && bank ? { bankAccountId: bank } : {}),
          lines: detail.data!.lines.filter((l) => (parseScaled(qty[l.position] ?? '0') ?? 0n) > 0n).map((l) => ({ position: l.position, quantity: qty[l.position]!.trim(), restock: restock[l.position] ?? true })),
        },
      }),
    successMessage: t('returns.toast.done'),
    onSuccess: (r) => {
      onOpenChange(false);
      onReturned(r);
    },
  });
  const submit = () => {
    const d = detail.data;
    if (!d) return;
    const picked = d.lines.filter((l) => (parseScaled(qty[l.position] ?? '0') ?? 0n) > 0n);
    if (picked.length === 0) return setErr(t('returns.errors.nothing'));
    for (const l of d.lines) {
      const v = parseScaled(qty[l.position] ?? '0');
      if (v === null) return setErr(tc('errors.invalidNumber'));
      if (v > scaledOrZero(l.quantity) - scaledOrZero(l.returnedQuantity)) return setErr(t('returns.errors.tooMany', { name: l.description }));
    }
    if (!reason.trim()) return setErr(t('returns.errors.reason'));
    setErr('');
    ret.mutate();
  };

  return (
    <PosDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('returns.title')}
      description={saleId ? undefined : t('returns.desc')}
      size="lg"
      footer={
        saleId ? (
          <>
            <Button variant="ghost" size="lg" onClick={() => setSaleId(null)} disabled={ret.isPending}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              {tc('actions.back')}
            </Button>
            <Button size="lg" variant="danger" onClick={submit} disabled={ret.isPending || !detail.data}>
              {t('returns.submit', { amount: formatMoney(scaledToString(estimate), detail.data?.currencyCode ?? 'USD') })}
            </Button>
          </>
        ) : undefined
      }
    >
      {!saleId ? (
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('returns.search')} aria-label={t('returns.search')} className="h-12 pl-10 text-base" />
          </div>
          {list.isLoading ? <Skeleton className="h-40 w-full" /> : null}
          {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : null}
          {list.data && list.data.items.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t('returns.noSales')}</p> : null}
          <ul className="divide-y divide-border rounded-xl border border-border">
            {list.data?.items.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setSaleId(s.id)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:outline-none">
                  <span>
                    <span className="block font-semibold">{s.number}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatDate(s.createdAt, locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      {s.isWalkIn ? '' : ` - ${s.contact.name}`}
                    </span>
                  </span>
                  <span className="tabular font-semibold">{formatMoney(s.total, s.currencyCode)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : detail.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : detail.isError ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : detail.data ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('returns.sale', { number: detail.data.number })}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[28rem] text-sm">
              <caption className="sr-only">{t('returns.lines')}</caption>
              <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 text-left">{tc('fields.description')}</th>
                  <th scope="col" className="py-2 text-right">{t('returns.returnable')}</th>
                  <th scope="col" className="py-2 text-right">{t('returns.qty')}</th>
                  <th scope="col" className="py-2 text-center">{t('returns.restock')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {detail.data.lines.map((l) => {
                  const max = scaledOrZero(l.quantity) - scaledOrZero(l.returnedQuantity);
                  return (
                    <tr key={l.position}>
                      <td className="py-2 pr-3">{l.description}</td>
                      <td className="tabular py-2 text-right">{trim4(scaledToString(max))}</td>
                      <td className="py-2 text-right">
                        <Input aria-label={t('returns.qtyFor', { name: l.description })} inputMode="decimal" disabled={max <= 0n} className="tabular ml-auto h-11 w-24 text-right" value={qty[l.position] ?? ''} onChange={(e) => setQty((s) => ({ ...s, [l.position]: e.target.value }))} placeholder="0" />
                      </td>
                      <td className="py-2 text-center">
                        <input type="checkbox" className="h-5 w-5" aria-label={t('returns.restockFor', { name: l.description })} checked={restock[l.position] ?? true} onChange={(e) => setRestock((s) => ({ ...s, [l.position]: e.target.checked }))} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="md:col-span-2">
              <Label htmlFor="ret-reason">{t('returns.reason')}</Label>
              <Input id="ret-reason" className="h-12" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="ret-method">{t('returns.method')}</Label>
              <Select id="ret-method" className="h-12" value={method} onChange={(e) => setMethod(e.target.value as TenderMethod)}>
                {TENDER_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`method.${m}` as 'method.CASH')}
                  </option>
                ))}
              </Select>
            </div>
            {method !== 'CASH' && accounts.length > 0 ? (
              <div>
                <Label htmlFor="ret-bank">{t('returns.account')}</Label>
                <Select id="ret-bank" className="h-12" value={bank} onChange={(e) => setBank(e.target.value)}>
                  <option value="">{t('returns.sameAccount')}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{t('returns.estimateNote')}</p>
          <div aria-live="assertive">
            {err ? <p role="alert" className="rounded-lg bg-danger-soft p-3 text-sm font-medium text-danger">{err}</p> : null}
            {ret.error ? <p role="alert" className="rounded-lg bg-danger-soft p-3 text-sm font-medium text-danger">{message(ret.error)}</p> : null}
          </div>
        </div>
      ) : null}
    </PosDialog>
  );
}
