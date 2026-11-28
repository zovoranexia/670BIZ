'use client';

import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useList, useListState, type Column } from '@/components/bo';
import { LICENSE_STATUSES, LICENSE_TONE, maskKey, type LicenseRow } from './licenses-shared';

const selectClass = 'h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function LicensesView() {
  const t = useTranslations('bo.platform.licenses');
  const locale = useLocale();
  const ls = useListState({ status: '' }, 25);
  const list = useList<LicenseRow>('platform', '/licensing/licenses', ls.params);

  const columns: Column<LicenseRow>[] = [
    { key: 'key', header: t('columns.key'), cell: (r) => <RowLink href={`/app/platform/licenses/${r.id}`} className="font-mono text-xs">{maskKey(r.key)}</RowLink> },
    { key: 'customer', header: t('columns.customer'), cell: (r) => <div className="min-w-0"><p className="truncate font-medium">{r.contact.name}</p>{r.contact.email ? <p className="truncate text-xs text-muted-foreground">{r.contact.email}</p> : null}</div> },
    { key: 'plan', header: t('columns.plan'), hideBelow: 'md', cell: (r) => r.plan.name },
    { key: 'status', header: t('columns.status'), cell: (r) => <StatusBadge status={r.status} tone={LICENSE_TONE[r.status]} label={t(`status.${r.status}` as 'status.ACTIVE')} /> },
    { key: 'installs', header: t('columns.installations'), align: 'right', hideBelow: 'sm', cell: (r) => <span className="tabular">{r.activeActivations} / {r.maxInstallations}</span> },
    { key: 'updatesUntil', header: t('columns.updatesUntil'), hideBelow: 'lg', cell: (r) => <span className="tabular text-muted-foreground">{formatDate(r.updatesUntil, locale)}</span> },
    { key: 'lastCheckIn', header: t('columns.lastCheckIn'), hideBelow: 'lg', cell: (r) => <span className="tabular text-muted-foreground">{r.lastCheckInAt ? formatDate(r.lastCheckInAt, locale) : '-'}</span> },
  ];

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <DataTable
        caption={t('caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/platform/licenses/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        toolbar={
          <select aria-label={t('filters.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className={selectClass}>
            <option value="">{t('filters.allStatuses')}</option>
            {LICENSE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}` as 'status.ACTIVE')}</option>)}
          </select>
        }
      />
    </div>
  );
}
