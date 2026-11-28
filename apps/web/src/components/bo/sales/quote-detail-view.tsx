'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Check, Copy, FileOutput, Pencil, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useResource, useToast } from '@/components/bo';
import { Fact, LinesCard } from './doc-parts';
import { copyText } from './sales-dialogs';
import { SALES_RESOURCES, SalesStatus, useFmt, type DocLine } from './sales-shared';

interface QuoteDetail {
  id: string;
  number: string;
  status: string;
  contact: { id: string; name: string; email: string | null };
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
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  convertedInvoiceId: string | null;
  publicUrl: string | null;
  lines: DocLine[];
}

export function QuoteDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const canConvertQuote = useCan('quote:convert');
  const canCreateInvoice = useCan('invoice:create');
  const can = { update: useCan('quote:update'), send: useCan('quote:send'), convert: canConvertQuote && canCreateInvoice };
  const q = useResource<QuoteDetail>('quotes', `/quotes/${id}`);
  const [pending, setPending] = useState('');

  const act = useApiMutation<{ action: 'send' | 'accept' | 'decline' | 'convert'; toast: string }, { invoice?: { id: string } }>({
    resource: SALES_RESOURCES,
    mutationFn: async (v) => {
      setPending(v.action);
      try {
        return (await api(`/quotes/${id}/${v.action}`, { method: 'POST' })) as { invoice?: { id: string } };
      } finally {
        setPending('');
      }
    },
    successMessage: (_r, v) => v.toast,
    onSuccess: (r, v) => {
      if (v.action === 'convert' && r.invoice) router.push(`/app/sales/invoices/${r.invoice.id}`);
    },
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const d = q.data;
  const open = d.status === 'SENT' || d.status === 'VIEWED';
  const expired = !!d.expiryDate && d.expiryDate.slice(0, 10) < new Date().toISOString().slice(0, 10) && open;
  const busy = act.isPending;

  const ask = async (action: 'send' | 'accept' | 'decline' | 'convert') => {
    const keys = { send: 'sendTitle', accept: 'acceptTitle', decline: 'declineTitle', convert: 'convertTitle' } as const;
    const toasts = { send: t('quotes.toast.sent'), accept: t('quotes.toast.accepted'), decline: t('quotes.toast.declined'), convert: t('quotes.toast.converted') };
    if (await confirm({ title: t(`quotes.confirm.${keys[action]}` as 'quotes.confirm.sendTitle'), body: action === 'send' && d.contact.email ? t('quotes.confirm.sendBody', { email: d.contact.email }) : undefined, danger: action === 'decline', confirmLabel: t(`quotes.actions.${action}` as 'quotes.actions.send') }))
      act.mutate({ action, toast: toasts[action] });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={d.number}
        subtitle={d.contact.name}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/app/sales/quotes">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {tc('actions.back')}
              </Link>
            </Button>
            {d.status === 'DRAFT' && can.update ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/app/sales/quotes/${id}/edit`}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.edit')}
                </Link>
              </Button>
            ) : null}
            {(d.status === 'DRAFT' || open) && can.send ? (
              <Button size="sm" variant={d.status === 'DRAFT' ? 'primary' : 'outline'} disabled={busy} onClick={() => void ask('send')}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {d.status === 'DRAFT' ? t('quotes.actions.send') : t('quotes.actions.resend')}
              </Button>
            ) : null}
            {open && can.update ? (
              <>
                <Button size="sm" disabled={busy} onClick={() => void ask('accept')}>
                  <Check className="h-4 w-4" aria-hidden="true" />
                  {t('quotes.actions.accept')}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void ask('decline')}>
                  <X className="h-4 w-4" aria-hidden="true" />
                  {t('quotes.actions.decline')}
                </Button>
              </>
            ) : null}
            {can.convert && !d.convertedInvoiceId && ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED'].includes(d.status) ? (
              <Button size="sm" variant={d.status === 'ACCEPTED' ? 'primary' : 'outline'} disabled={busy} onClick={() => void ask('convert')}>
                <FileOutput className="h-4 w-4" aria-hidden="true" />
                {t('quotes.actions.convert')}
              </Button>
            ) : null}
            {d.publicUrl && open ? (
              <Button
                size="sm"
                variant="outline"
                onClick={async () => (await copyText(d.publicUrl!)) ? toast.success(t('quotes.toast.linkCopied')) : toast.error(t('invoices.copyFailed'))}
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                {t('quotes.actions.copyLink')}
              </Button>
            ) : null}
          </div>
        }
      />
      {expired ? (
        <p role="status" className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
          {t('quotes.expiredBanner', { date: fmt.date(d.expiryDate) })}
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>{t('detail.summary')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
            <Fact label={tc('fields.status')}>
              <SalesStatus status={d.status} />
            </Fact>
            <Fact label={tc('fields.customer')}>
              <Link href={`/app/crm/contacts/${d.contact.id}`} className="font-medium text-brand-primary hover:underline">
                {d.contact.name}
              </Link>
            </Fact>
            <Fact label={t('form.issueDate')}>{fmt.date(d.issueDate)}</Fact>
            <Fact label={t('quotes.expiryDate')}>{d.expiryDate ? fmt.date(d.expiryDate) : '-'}</Fact>
            <Fact label={tc('fields.reference')}>{d.reference || '-'}</Fact>
            {d.sentAt ? <Fact label={t('detail.sentAt')}>{fmt.dateTime(d.sentAt)}</Fact> : null}
            {d.acceptedAt ? <Fact label={t('quotes.acceptedAt')}>{fmt.dateTime(d.acceptedAt)}</Fact> : null}
            {d.declinedAt ? <Fact label={t('quotes.declinedAt')}>{fmt.dateTime(d.declinedAt)}</Fact> : null}
            {d.convertedInvoiceId ? (
              <Fact label={t('quotes.invoice')}>
                <Link href={`/app/sales/invoices/${d.convertedInvoiceId}`} className="font-medium text-brand-primary hover:underline">
                  {t('quotes.viewInvoice')}
                </Link>
              </Fact>
            ) : null}
          </dl>
        </CardContent>
      </Card>
      <LinesCard lines={d.lines} currency={d.currencyCode} totals={{ subtotal: d.subtotal, discount: d.discountTotal, tax: d.taxTotal, total: d.total }} />
      {d.notes || d.terms ? (
        <Card>
          <CardContent className="grid gap-4 pt-5 text-sm md:grid-cols-2">
            {d.notes ? (
              <div>
                <h3 className="mb-1 font-semibold">{tc('fields.notes')}</h3>
                <p className="whitespace-pre-wrap text-muted-foreground">{d.notes}</p>
              </div>
            ) : null}
            {d.terms ? (
              <div>
                <h3 className="mb-1 font-semibold">{t('form.terms')}</h3>
                <p className="whitespace-pre-wrap text-muted-foreground">{d.terms}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {pending ? tc('table.loading') : ''}
      </span>
    </div>
  );
}
