'use client';

import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { DataTable, PageHeader, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { RECURRING_STATUSES, SalesStatus, useFmt } from './sales-shared';

export interface RecurringRow {
  id: string;
  name: string;
  status: string;
  frequency: string;
  intervalCount: number;
  nextRunDate: string;
  occurrenceCount: number;
  maxOccurrences: number | null;
  autoSend: boolean;
  currencyCode: string;
  contact: { id: string; name: string };
  lines: { quantity: string; unitPrice: string; discountPercent: string }[];
}

export function RecurringView() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const canCreate = useCan('recurring_invoice:create');
  const ls = useListState({ status: '' });
  const list = useList<RecurringRow>('recurring', '/recurring-invoices', ls.params);
  // The API list has no status filter: filter the loaded page client-side so the tab still works.
  const data = list.data && ls.filters.status ? { ...list.data, items: list.data.items.filter((r) => r.status === ls.filters.status) } : list.data;

  const cols: Column<RecurringRow>[] = [
    { key: 'name', header: tc('fields.name'), cell: (r) => <RowLink href={`/app/sales/recurring/${r.id}`}>{r.name}</RowLink> },
    { key: 'customer', header: tc('fields.customer'), cell: (r) => <span className="block max-w-[14rem] truncate">{r.contact.name}</span>, hideBelow: 'sm' },
    { key: 'freq', header: t('recurring.frequency'), cell: (r) => t('recurring.every', { count: r.intervalCount, frequency: t(`frequency.${r.frequency}` as 'frequency.MONTHLY') }), hideBelow: 'md' },
    { key: 'next', header: t('recurring.nextRun'), cell: (r) => (r.status === 'ACTIVE' ? fmt.date(r.nextRunDate) : '-') },
    { key: 'runs', header: t('recurring.runs'), align: 'right', cell: (r) => (r.maxOccurrences ? `${r.occurrenceCount} / ${r.maxOccurrences}` : r.occurrenceCount), hideBelow: 'md' },
    { key: 'status', header: tc('fields.status'), cell: (r) => <SalesStatus status={r.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title={t('recurring.title')}
        subtitle={t('recurring.subtitle')}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/app/sales/recurring/new">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('recurring.new')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('recurring.title')}
        columns={cols}
        data={data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/sales/recurring/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        emptyTitle={t('recurring.empty')}
        toolbar={
          <div>
            <Label htmlFor="rec-f-status" className="mb-1 text-xs">
              {tc('fields.status')}
            </Label>
            <Select id="rec-f-status" className="h-9 w-44" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{tc('fields.all')}</option>
              {RECURRING_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}` as 'status.PAID')}
                </option>
              ))}
            </Select>
          </div>
        }
      />
    </div>
  );
}
