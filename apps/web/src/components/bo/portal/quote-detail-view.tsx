'use client';

import { useTranslations } from 'next-intl';
import { ArrowLeft, Check, X } from 'lucide-react';
import { ErrorState, Skeleton, useApiMutation, useConfirm, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { DocLinesTable, Fact, Notice, PortalHeading, QuoteStatusBadge, Totals, useFormatters } from './portal-ui';
import { PORTAL, usePortalPath, type QuoteDetail } from './portal-api';

export function PortalQuoteDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.portal.quote');
  const path = usePortalPath();
  const f = useFormatters();
  const confirm = useConfirm();
  const base = `/portal/quotes/${encodeURIComponent(id)}`;
  const q = useResource<QuoteDetail>(PORTAL, base);
  const quote = q.data;

  const accept = useApiMutation<void, QuoteDetail>({ resource: PORTAL, mutationFn: () => api<QuoteDetail>(`${base}/accept`, { method: 'POST', body: {} }), successMessage: t('accepted') });
  const decline = useApiMutation<void, QuoteDetail>({ resource: PORTAL, mutationFn: () => api<QuoteDetail>(`${base}/decline`, { method: 'POST', body: {} }), successMessage: t('declined') });

  const back = (
    <Link href={path('/quotes')} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary underline-offset-4 hover:underline">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('back')}
    </Link>
  );

  if (q.error && !quote) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  if (!quote) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="mt-6 h-32 w-full" />
        <Skeleton className="mt-4 h-56 w-full" />
      </>
    );
  }

  const cur = quote.currencyCode;
  const total = f.money(quote.total, cur);
  const busy = accept.isPending || decline.isPending;

  const onAccept = async () => {
    if (await confirm({ title: t('acceptTitle'), body: t('acceptBody', { number: quote.number, total }), confirmLabel: t('accept') })) accept.mutate();
  };
  const onDecline = async () => {
    if (await confirm({ title: t('declineTitle'), body: t('declineBody', { number: quote.number }), confirmLabel: t('decline'), danger: true })) decline.mutate();
  };

  return (
    <>
      <PortalHeading
        back={back}
        title={t('title', { number: quote.number })}
        actions={
          quote.canRespond ? (
            <>
              <Button variant="outline" onClick={() => void onDecline()} disabled={busy}>
                <X className="h-4 w-4" aria-hidden="true" />
                {t('decline')}
              </Button>
              <Button onClick={() => void onAccept()} disabled={busy}>
                <Check className="h-4 w-4" aria-hidden="true" />
                {t('accept')}
              </Button>
            </>
          ) : undefined
        }
      />

      <div className="space-y-3" aria-live="polite">
        {quote.canRespond ? <Notice tone="info">{t('respondHint')}</Notice> : null}
        {quote.status === 'ACCEPTED' ? <Notice tone="success">{t('acceptedNotice')}</Notice> : null}
        {quote.status === 'DECLINED' ? <Notice tone="info">{t('declinedNotice')}</Notice> : null}
        {quote.status === 'EXPIRED' ? <Notice tone="warning">{t('expiredNotice')}</Notice> : null}
        {quote.status === 'CONVERTED' ? <Notice tone="info">{t('convertedNotice')}</Notice> : null}
      </div>

      <section className="mt-5 grid gap-5 rounded-xl border border-border bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <dl className="contents">
          <Fact label={t('issueDate')}>{f.date(quote.issueDate)}</Fact>
          <Fact label={t('validUntil')}>{f.date(quote.expiryDate)}</Fact>
          <Fact label={t('reference')}>{quote.reference || '-'}</Fact>
          <Fact label={t('status')}>
            <QuoteStatusBadge status={quote.status} />
          </Fact>
        </dl>
      </section>

      <div className="mt-6">
        <DocLinesTable
          lines={quote.lines}
          currency={cur}
          caption={t('linesCaption')}
          labels={{ description: t('description'), quantity: t('quantity'), unitPrice: t('unitPrice'), discount: t('discount'), tax: t('tax'), lineTotal: t('lineTotal') }}
        />
      </div>

      <div className="mt-5">
        <Totals
          rows={[
            { label: t('subtotal'), value: f.money(quote.subtotal, cur) },
            ...(Number(quote.discountTotal) !== 0 ? [{ label: t('discountTotal'), value: `-${f.money(quote.discountTotal, cur)}` }] : []),
            { label: t('taxTotal'), value: f.money(quote.taxTotal, cur) },
            { label: t('total'), value: total, strong: true },
          ]}
        />
      </div>

      {quote.notes || quote.terms ? (
        <section className="mt-8 grid gap-5 sm:grid-cols-2">
          {quote.notes ? (
            <div>
              <h2 className="mb-1 text-sm font-bold">{t('notes')}</h2>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{quote.notes}</p>
            </div>
          ) : null}
          {quote.terms ? (
            <div>
              <h2 className="mb-1 text-sm font-bold">{t('terms')}</h2>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{quote.terms}</p>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
