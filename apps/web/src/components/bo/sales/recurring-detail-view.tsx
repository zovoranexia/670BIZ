'use client';

import { useTranslations } from 'next-intl';
import { ArrowLeft, Pause, Pencil, Play, PlayCircle, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { DataTable, ErrorState, PageHeader, RowLink, Skeleton, useApiMutation, useCan, useConfirm, useList, useListState, useResource, type Column } from '@/components/bo';
import { Fact, LinesCard } from './doc-parts';
import { SALES_RESOURCES, SalesStatus, useFmt, type DocLine } from './sales-shared';

interface RecurringDetail {
  id: string;
  name: string;
  status: string;
  contact: { id: string; name: string; email: string | null };
  frequency: string;
  intervalCount: number;
  startDate: string;
  nextRunDate: string;
  endDate: string | null;
  lastRunAt: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
  daysUntilDue: number;
  autoSend: boolean;
  currencyCode: string;
  notes: string | null;
  terms: string | null;
  lines: DocLine[];
}
interface HistoryRow {
  id: string;
  number: string;
  status: string;
  issueDate: string;
  dueDate: string;
  total: string;
  balanceDue: string;
  currencyCode: string;
}

export function RecurringDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const confirm = useConfirm();
  const canUpdate = useCan('recurring_invoice:update');
  const canCancel = useCan('recurring_invoice:delete');
  const canInvoice = useCan('invoice:create');
  const canReadInvoices = useCan('invoice:read');
  const r = useResource<RecurringDetail>('recurring', `/recurring-invoices/${id}`);
  const ls = useListState({}, 10);
  const history = useList<HistoryRow>('recurring', `/recurring-invoices/${id}/invoices`, ls.params, { enabled: canReadInvoices });
  const act = useApiMutation<{ action: 'pause' | 'resume' | 'cancel' | 'run'; toast: string }>({
    resource: SALES_RESOURCES,
    mutationFn: (v) => api(`/recurring-invoices/${id}/${v.action}`, { method: 'POST' }),
    successMessage: (_r, v) => v.toast,
  });

  if (r.isError) return <ErrorState error={r.error} onRetry={() => void r.refetch()} />;
  if (!r.data) return <Skeleton className="h-96 w-full" />;
  const d = r.data;
  const final = d.status === 'COMPLETED' || d.status === 'CANCELLED';
  const busy = act.isPending;

  const cols: Column<HistoryRow>[] = [
    { key: 'number', header: t('invoices.col.number'), cell: (x) => <RowLink href={`/app/sales/invoices/${x.id}`}>{x.number}</RowLink> },
    { key: 'issue', header: t('form.issueDate'), cell: (x) => fmt.date(x.issueDate) },
    { key: 'status', header: tc('fields.status'), cell: (x) => <SalesStatus status={x.status} /> },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (x) => <span className="tabular">{fmt.money(x.total, x.currencyCode)}</span> },
    { key: 'balance', header: tc('fields.balance'), align: 'right', hideBelow: 'sm', cell: (x) => <span className="tabular">{fmt.money(x.balanceDue, x.currencyCode)}</span> },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={d.name}
        subtitle={d.contact.name}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/app/sales/recurring">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {tc('actions.back')}
              </Link>
            </Button>
            {!final && canUpdate ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/app/sales/recurring/${id}/edit`}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.edit')}
                </Link>
              </Button>
            ) : null}
            {d.status === 'ACTIVE' && canUpdate && canInvoice ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  if (await confirm({ title: t('recurring.confirm.runTitle'), body: t('recurring.confirm.runBody'), confirmLabel: t('recurring.actions.run') })) act.mutate({ action: 'run', toast: t('recurring.toast.ran') });
                }}
              >
                <PlayCircle className="h-4 w-4" aria-hidden="true" />
                {t('recurring.actions.run')}
              </Button>
            ) : null}
            {d.status === 'ACTIVE' && canUpdate ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act.mutate({ action: 'pause', toast: t('recurring.toast.paused') })}>
                <Pause className="h-4 w-4" aria-hidden="true" />
                {t('recurring.actions.pause')}
              </Button>
            ) : null}
            {d.status === 'PAUSED' && canUpdate ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act.mutate({ action: 'resume', toast: t('recurring.toast.resumed') })}>
                <Play className="h-4 w-4" aria-hidden="true" />
                {t('recurring.actions.resume')}
              </Button>
            ) : null}
            {!final && canCancel ? (
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('recurring.confirm.cancelTitle'), body: t('recurring.confirm.cancelBody'), confirmLabel: t('recurring.actions.cancel') })) act.mutate({ action: 'cancel', toast: t('recurring.toast.cancelled') });
                }}
              >
                <XCircle className="h-4 w-4" aria-hidden="true" />
                {t('recurring.actions.cancel')}
              </Button>
            ) : null}
          </div>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>{t('recurring.schedule')}</CardTitle>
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
            <Fact label={t('recurring.frequency')}>{t('recurring.every', { count: d.intervalCount, frequency: t(`frequency.${d.frequency}` as 'frequency.MONTHLY') })}</Fact>
            <Fact label={t('recurring.nextRun')}>{d.status === 'ACTIVE' ? fmt.date(d.nextRunDate) : '-'}</Fact>
            <Fact label={t('recurring.startDate')}>{fmt.date(d.startDate)}</Fact>
            <Fact label={t('recurring.endDate')}>{d.endDate ? fmt.date(d.endDate) : '-'}</Fact>
            <Fact label={t('recurring.runs')}>{d.maxOccurrences ? `${d.occurrenceCount} / ${d.maxOccurrences}` : d.occurrenceCount}</Fact>
            <Fact label={t('recurring.lastRun')}>{d.lastRunAt ? fmt.dateTime(d.lastRunAt) : '-'}</Fact>
            <Fact label={t('recurring.daysUntilDue')}>{d.daysUntilDue}</Fact>
            <Fact label={t('recurring.autoSend')}>{d.autoSend ? tc('actions.yes') : tc('actions.no')}</Fact>
          </dl>
        </CardContent>
      </Card>
      <LinesCard lines={d.lines} currency={d.currencyCode} />
      {canReadInvoices ? (
        <section aria-labelledby="rec-history">
          <h2 id="rec-history" className="mb-2 font-display text-lg font-bold">
            {t('recurring.history')}
          </h2>
          <DataTable
            caption={t('recurring.history')}
            columns={cols}
            data={history.data}
            loading={history.isLoading}
            fetching={history.isFetching}
            error={history.error}
            onRetry={() => void history.refetch()}
            rowKey={(x) => x.id}
            rowHref={(x) => `/app/sales/invoices/${x.id}`}
            onPage={ls.setPage}
            onPageSize={ls.setPageSize}
            emptyTitle={t('recurring.noHistory')}
          />
        </section>
      ) : null}
    </div>
  );
}
