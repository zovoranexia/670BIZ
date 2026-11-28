'use client';

import { useTranslations } from 'next-intl';
import { ArrowLeft, CreditCard, Download } from 'lucide-react';
import { ErrorState, Skeleton, useApiMutation, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { DocLinesTable, Fact, InvoiceStatusBadge, Notice, PortalHeading, Totals, useFormatters, useMethodLabel } from './portal-ui';
import { PORTAL, downloadPortalFile, usePortalPath, type InvoiceDetail } from './portal-api';

export function PortalInvoiceDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.portal.invoice');
  const path = usePortalPath();
  const f = useFormatters();
  const method = useMethodLabel();
  const q = useResource<InvoiceDetail>(PORTAL, `/portal/invoices/${encodeURIComponent(id)}`);
  const inv = q.data;
  const pdf = useApiMutation<void>({
    resource: [],
    mutationFn: () => downloadPortalFile(`/portal/invoices/${encodeURIComponent(id)}/pdf`, `${inv?.number ?? 'invoice'}.pdf`),
  });

  const back = (
    <Link href={path('/invoices')} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary underline-offset-4 hover:underline">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('back')}
    </Link>
  );

  if (q.error && !inv) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  if (!inv) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="mt-6 h-40 w-full" />
        <Skeleton className="mt-4 h-56 w-full" />
      </>
    );
  }

  const cur = inv.currencyCode;
  const hasCredit = Number(inv.amountCredited) !== 0;
  const hasDiscount = Number(inv.discountTotal) !== 0;
  const hasShipping = Number(inv.shippingAmount) !== 0;

  return (
    <>
      <PortalHeading
        back={back}
        title={t('title', { number: inv.number })}
        actions={
          <>
            <Button variant="outline" onClick={() => pdf.mutate()} disabled={pdf.isPending}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {pdf.isPending ? t('downloading') : t('downloadPdf')}
            </Button>
            {inv.payToken ? (
              <Button asChild variant="accent">
                <Link href={`/pay/${encodeURIComponent(inv.payToken)}`}>
                  <CreditCard className="h-4 w-4" aria-hidden="true" />
                  {t('payNow')}
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <div className="space-y-3" aria-live="polite">
        {inv.status === 'PAID' ? <Notice tone="success">{t('paidNotice')}</Notice> : null}
        {inv.status === 'VOID' ? <Notice tone="info">{t('voidNotice')}</Notice> : null}
        {inv.overdue && inv.payable ? <Notice tone="warning">{t('overdueNotice')}</Notice> : null}
        {pdf.isError ? <Notice tone="danger">{t('downloadFailed')}</Notice> : null}
      </div>

      <section className="mt-5 grid gap-5 rounded-xl border border-border bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <dl className="contents">
          <Fact label={t('issueDate')}>{f.date(inv.issueDate)}</Fact>
          <Fact label={t('dueDate')}>{f.date(inv.dueDate)}</Fact>
          <Fact label={t('billedTo')}>{inv.contact.name}</Fact>
          <Fact label={t('reference')}>{inv.reference || '-'}</Fact>
          <Fact label={t('status')}>
            <InvoiceStatusBadge status={inv.status} overdue={inv.overdue} />
          </Fact>
        </dl>
      </section>
      {inv.payToken ? <p className="mt-2 text-xs text-muted-foreground print:hidden">{t('payNowHint')}</p> : null}

      <div className="mt-6">
        <DocLinesTable
          lines={inv.lines}
          currency={cur}
          caption={t('linesCaption')}
          labels={{ description: t('description'), quantity: t('quantity'), unitPrice: t('unitPrice'), discount: t('discount'), tax: t('tax'), lineTotal: t('lineTotal') }}
        />
      </div>

      <div className="mt-5">
        <Totals
          rows={[
            { label: t('subtotal'), value: f.money(inv.subtotal, cur) },
            ...(hasDiscount ? [{ label: t('discountTotal'), value: `-${f.money(inv.discountTotal, cur)}` }] : []),
            { label: t('taxTotal'), value: f.money(inv.taxTotal, cur) },
            ...(hasShipping ? [{ label: t('shipping'), value: f.money(inv.shippingAmount, cur) }] : []),
            { label: t('total'), value: f.money(inv.total, cur), strong: true },
            { label: t('paid'), value: f.money(inv.amountPaid, cur), tone: 'success' as const },
            ...(hasCredit ? [{ label: t('credited'), value: f.money(inv.amountCredited, cur) }] : []),
            { label: t('balanceDue'), value: f.money(inv.balanceDue, cur), strong: true, tone: inv.payable && inv.overdue ? ('danger' as const) : undefined },
          ]}
        />
      </div>

      <section aria-labelledby="payments-heading" className="mt-8">
        <h2 id="payments-heading" className="mb-3 font-display text-lg font-bold">
          {t('payments')}
        </h2>
        {inv.payments.length ? (
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full min-w-[26rem] border-collapse text-sm">
              <caption className="sr-only">{t('paymentsCaption')}</caption>
              <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('paymentNumber')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('paymentDate')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('paymentMethod')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('paymentAmount')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {inv.payments.map((p) => (
                  <tr key={p.number}>
                    <td className="px-3 py-2.5">{p.number}</td>
                    <td className="px-3 py-2.5">{f.date(p.date)}</td>
                    <td className="px-3 py-2.5">{method(p.method)}</td>
                    <td className="tabular px-3 py-2.5 text-right font-medium">{f.money(p.amount, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('paymentsEmpty')}</p>
        )}
      </section>

      {inv.notes || inv.terms ? (
        <section className="mt-8 grid gap-5 sm:grid-cols-2">
          {inv.notes ? (
            <div>
              <h2 className="mb-1 text-sm font-bold">{t('notes')}</h2>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{inv.notes}</p>
            </div>
          ) : null}
          {inv.terms ? (
            <div>
              <h2 className="mb-1 text-sm font-bold">{t('terms')}</h2>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{inv.terms}</p>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
