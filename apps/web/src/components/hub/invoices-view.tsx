'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { CreditCard, FileDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandLoader } from '@/components/brand/brand-loader';
import { useRouter } from '@/i18n/navigation';
import { ApiError } from '@/lib/http';
import { downloadInvoicePdf, hubApi, type HubInvoice } from '@/lib/hub-api';
import { formatDate, formatMoney } from '@/lib/format';
import { EmptyState, PageHeader, QueryError, Skeleton, StatusBadge } from './hub-ui';

const PAYABLE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'];

export function InvoicesView() {
  const t = useTranslations('hub.invoices');
  const te = useTranslations('hub.errors');
  const locale = useLocale();
  const router = useRouter();
  const q = useQuery({ queryKey: ['hub', 'invoices'], queryFn: hubApi.invoices });
  const [busy, setBusy] = useState<{ id: string; kind: 'pdf' | 'pay' } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof ApiError && e.status === 404 ? t('linkUnavailable') : te('generic'));

  /** The invoice detail carries the pay token; the pay page itself lives at /pay/<token>. */
  const pay = async (inv: HubInvoice) => {
    setBusy({ id: inv.id, kind: 'pay' });
    setError(null);
    try {
      const token = (await hubApi.invoice(inv.id)).payLink?.token;
      if (!token) throw new ApiError(404, 'NO_PAY_LINK', 'No pay link');
      router.push(`/pay/${token}`);
    } catch (e) {
      fail(e);
      setBusy(null);
    }
  };
  const pdf = async (inv: HubInvoice) => {
    setBusy({ id: inv.id, kind: 'pdf' });
    setError(null);
    try {
      await downloadInvoicePdf(inv);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  // The API list does not filter drafts for customers; a draft is not an invoice they have received.
  const rows = q.data?.filter((i) => i.status !== 'DRAFT');

  return (
    <>
      <PageHeader title={t('title')} />
      {error ? <p role="alert" className="mb-5 rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger">{error}</p> : null}
      {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Skeleton className="h-64" /> : !rows?.length ? <EmptyState>{t('empty')}</EmptyState> : (
        <div className="relative overflow-x-auto rounded-2xl border border-border bg-surface shadow-sm">
          {busy ? <BrandLoader variant="overlay" label={busy.kind === 'pdf' ? t('generatingPdf') : t('openingPayment')} /> : null}
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
                {[t('number'), t('date'), t('due'), t('amount'), t('balance'), t('status')].map((h, i) => (
                  <th key={h} scope="col" className={`px-5 py-3 font-semibold ${i >= 3 && i <= 4 ? 'text-right' : ''}`}>{h}</th>
                ))}
                <th scope="col" className="px-5 py-3"><span className="sr-only">{t('actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((inv) => (
                <tr key={inv.id} className="border-b border-border last:border-0">
                  <td className="px-5 py-4"><p className="font-mono font-semibold">{inv.number}</p>{inv.reference ? <p className="text-xs text-muted-foreground">{inv.reference}</p> : null}</td>
                  <td className="px-5 py-4">{formatDate(inv.issueDate, locale)}</td>
                  <td className="px-5 py-4">{formatDate(inv.dueDate, locale)}</td>
                  <td className="tabular px-5 py-4 text-right font-semibold">{formatMoney(inv.total, inv.currencyCode)}</td>
                  <td className="tabular px-5 py-4 text-right font-semibold">{formatMoney(inv.balanceDue, inv.currencyCode)}</td>
                  <td className="px-5 py-4"><StatusBadge status={inv.status} label={t(`statusValues.${inv.status}`)} /></td>
                  <td className="px-5 py-4">
                    <div className="flex justify-end gap-2">
                      {inv.status !== 'VOID' ? (
                        <Button variant="ghost" size="sm" onClick={() => void pdf(inv)} disabled={busy !== null} aria-label={`${t('pdf')} ${inv.number}`}><FileDown className="h-4 w-4" aria-hidden="true" />PDF</Button>
                      ) : null}
                      {PAYABLE.includes(inv.status) && Number(inv.balanceDue) > 0 ? (
                        <Button size="sm" variant="accent" onClick={() => void pay(inv)} disabled={busy !== null} aria-label={`${t('pay')} ${inv.number}`}><CreditCard className="h-4 w-4" aria-hidden="true" />{t('pay')}</Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
