'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandLoader } from '@/components/brand/brand-loader';
import { StatusBadge } from '@/components/hub/hub-ui';
import { api, ApiError } from '@/lib/http';
import { formatDate } from '@/lib/format';

interface PublicQuote {
  quote: {
    number: string;
    status: 'VIEWED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'CONVERTED';
    issueDate: string;
    expiryDate: string | null;
    currencyCode: string;
    reference: string | null;
    notes: string | null;
    terms: string | null;
    subtotal: string;
    discountTotal: string;
    taxTotal: string;
    total: string;
    lines: { description: string; quantity: string; unitPrice: string; discountPercent: string; taxPercent: string; lineTotal: string }[];
    customer: { name: string };
  };
  organization: { name: string; logoUrl: string | null; footer: string | null };
  /** True while the customer can still accept or decline. */
  open: boolean;
}

/** Decimal strings from the API are exact; format for display only (never do arithmetic on them as floats). */
const money = (v: string, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(v));

/**
 * Public quote page (no login) behind the link in the quote e-mail. The 256-bit token in the URL is the
 * only credential. The customer can read the quote and accept or decline it once; both actions ask for a
 * confirmation first because they are visible to the sender.
 */
export function QuoteView({ token }: { token: string }) {
  const t = useTranslations('quote');
  const locale = useLocale();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<'accept' | 'decline' | null>(null);

  const q = useQuery({
    queryKey: ['public-quote', token],
    queryFn: () => api<PublicQuote>(`/public/quotes/${token}`, { auth: false }),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });

  const respond = useMutation({
    mutationFn: (action: 'accept' | 'decline') => api<{ status: string }>(`/public/quotes/${token}/${action}`, { method: 'POST', auth: false, body: {} }),
    onSettled: () => {
      setConfirming(null);
      void qc.invalidateQueries({ queryKey: ['public-quote', token] });
    },
  });

  if (q.isLoading) return <div className="flex min-h-[40vh] items-center justify-center"><BrandLoader showLabel /></div>;
  if (q.isError) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return <div className="rounded-2xl border border-border bg-surface p-10 text-center"><h1 className="font-display text-xl font-extrabold">{notFound ? t('notFound') : t('error')}</h1></div>;
  }

  const { quote, organization: org, open } = q.data!;
  const accepted = quote.status === 'ACCEPTED' || quote.status === 'CONVERTED';
  const failed = respond.isError ? (respond.error instanceof ApiError ? respond.error.message : t('error')) : null;

  return (
    <div className="relative rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
      {respond.isPending ? <BrandLoader variant="overlay" label={t('sending')} /> : null}

      {accepted ? (
        <div role="status" className="mb-5 flex items-center gap-3 rounded-lg bg-success-soft px-4 py-3 text-sm font-semibold text-success">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> {t('acceptedThanks', { org: org.name })}
        </div>
      ) : null}
      {quote.status === 'DECLINED' ? (
        <div role="status" className="mb-5 flex items-center gap-3 rounded-lg bg-surface-sunken px-4 py-3 text-sm font-semibold text-muted-foreground">
          <XCircle className="h-5 w-5" aria-hidden="true" /> {t('declinedNote')}
        </div>
      ) : null}
      {quote.status === 'EXPIRED' ? <p role="status" className="mb-5 rounded-lg bg-warning-soft px-4 py-3 text-sm font-medium text-warning">{t('expiredNote', { org: org.name })}</p> : null}
      {failed ? <p role="alert" className="mb-5 rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger">{failed}</p> : null}

      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-muted-foreground">{org.name}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('quoteLabel')}</p>
          <h1 className="font-mono text-2xl font-extrabold">{quote.number}</h1>
        </div>
        <StatusBadge status={quote.status} label={t(`statusValues.${quote.status}` as never)} />
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">{t('preparedFor')}</dt><dd className="font-semibold">{quote.customer.name}</dd></div>
        <div className="text-right">
          <dt className="text-xs text-muted-foreground">{quote.expiryDate ? t('validUntil') : t('issued')}</dt>
          <dd className="font-semibold">{formatDate(quote.expiryDate ?? quote.issueDate, locale)}</dd>
        </div>
      </dl>

      <div className="mt-6 overflow-x-auto rounded-xl border border-border">
        <table className="w-full min-w-[420px] text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2.5">{t('description')}</th>
              <th scope="col" className="px-4 py-2.5 text-right">{t('qty')}</th>
              <th scope="col" className="px-4 py-2.5 text-right">{t('unitPrice')}</th>
              <th scope="col" className="px-4 py-2.5 text-right">{t('amount')}</th>
            </tr>
          </thead>
          <tbody>
            {quote.lines.map((l, i) => (
              <tr key={i} className="border-t border-border">
                <td className="px-4 py-2.5">{l.description}</td>
                <td className="tabular px-4 py-2.5 text-right">{Number(l.quantity)}</td>
                <td className="tabular px-4 py-2.5 text-right">{money(l.unitPrice, quote.currencyCode)}</td>
                <td className="tabular px-4 py-2.5 text-right">{money(l.lineTotal, quote.currencyCode)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className="ml-auto mt-4 w-full max-w-xs space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-muted-foreground">{t('subtotal')}</dt><dd className="tabular">{money(quote.subtotal, quote.currencyCode)}</dd></div>
        {Number(quote.discountTotal) ? <div className="flex justify-between"><dt className="text-muted-foreground">{t('discount')}</dt><dd className="tabular">-{money(quote.discountTotal, quote.currencyCode)}</dd></div> : null}
        {Number(quote.taxTotal) ? <div className="flex justify-between"><dt className="text-muted-foreground">{t('tax')}</dt><dd className="tabular">{money(quote.taxTotal, quote.currencyCode)}</dd></div> : null}
        <div className="flex justify-between border-t border-border pt-2 text-base font-extrabold"><dt>{t('total')}</dt><dd className="tabular text-brand-primary">{money(quote.total, quote.currencyCode)}</dd></div>
      </dl>

      {quote.notes ? <section className="mt-6"><h2 className="text-sm font-bold">{t('notes')}</h2><p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{quote.notes}</p></section> : null}
      {quote.terms ? <section className="mt-4"><h2 className="text-sm font-bold">{t('terms')}</h2><p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{quote.terms}</p></section> : null}

      {open ? (
        confirming ? (
          <div role="alertdialog" aria-labelledby="quote-confirm" className="mt-8 rounded-xl border border-brand-primary bg-brand-tint p-5">
            <p id="quote-confirm" className="text-sm font-medium">{confirming === 'accept' ? t('confirmAcceptBody', { org: org.name }) : t('confirmDeclineBody', { org: org.name })}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button onClick={() => respond.mutate(confirming)} disabled={respond.isPending}>{confirming === 'accept' ? t('confirm') : t('confirmDecline')}</Button>
              <Button variant="outline" onClick={() => setConfirming(null)} disabled={respond.isPending}>{t('cancel')}</Button>
            </div>
          </div>
        ) : (
          <div className="mt-8 flex flex-wrap gap-2">
            <Button onClick={() => { respond.reset(); setConfirming('accept'); }}>{t('accept')}</Button>
            <Button variant="outline" onClick={() => { respond.reset(); setConfirming('decline'); }}>{t('decline')}</Button>
          </div>
        )
      ) : null}

      {org.footer ? <p className="mt-8 whitespace-pre-line border-t border-border pt-4 text-xs text-muted-foreground">{org.footer}</p> : null}
    </div>
  );
}
