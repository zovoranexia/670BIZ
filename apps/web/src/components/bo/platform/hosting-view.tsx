'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Select } from '@/components/ui/form';
import { formatDate, formatMoney } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useList, useListState, type Column } from '@/components/bo';
import { HOSTING_STATUSES, type HostingSub } from './hosting-forms';
import { toneFor } from './platform2-ui';

export function HostingView() {
  const t = useTranslations('bo.platform.hosting');
  const locale = useLocale();
  const ls = useListState({ status: '' });
  const list = useList<HostingSub>('platform-hosting', '/licensing/hosting', ls.params);

  const cols: Column<HostingSub>[] = [
    { key: 'number', header: t('columns.number'), cell: (s) => <RowLink href={`/app/platform/hosting/${s.id}`}>{s.number}</RowLink> },
    { key: 'customer', header: t('columns.customer'), cell: (s) => s.contact.name },
    { key: 'plan', header: t('columns.plan'), hideBelow: 'md', cell: (s) => s.plan.name },
    { key: 'status', header: t('columns.status'), cell: (s) => <StatusBadge status={s.status} label={t(`status.${s.status}`)} tone={toneFor(s.status)} /> },
    { key: 'interval', header: t('columns.interval'), hideBelow: 'lg', cell: (s) => t(`interval.${s.billingInterval}`) },
    { key: 'amount', header: t('columns.amount'), align: 'right', hideBelow: 'sm', cell: (s) => <span className="tabular">{formatMoney(s.amount, s.currencyCode)}</span> },
    {
      key: 'periodEnd',
      header: t('columns.periodEnd'),
      hideBelow: 'md',
      cell: (s) => (
        <span className="tabular">
          {formatDate(s.currentPeriodEnd, locale)}
          {s.cancelAtPeriodEnd ? <span className="ml-1.5 text-xs text-warning">{t('cancelsAtEnd')}</span> : null}
        </span>
      ),
    },
    {
      key: 'instance',
      header: t('columns.instance'),
      hideBelow: 'lg',
      cell: (s) => (s.instance ? <StatusBadge status={s.instance.status} label={t(`instanceStatus.${s.instance.status}`)} tone={toneFor(s.instance.status)} /> : <span className="text-muted-foreground">{t('noInstance')}</span>),
    },
  ];

  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(s) => s.id}
        rowHref={(s) => `/app/platform/hosting/${s.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty.title')}
        emptyBody={t('empty.body')}
        toolbar={
          <Select aria-label={t('filters.label')} value={String(ls.filters.status ?? '')} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[10rem]">
            <option value="">{t('filters.all')}</option>
            {HOSTING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </Select>
        }
      />
    </>
  );
}
