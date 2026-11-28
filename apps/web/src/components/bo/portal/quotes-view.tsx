'use client';

import { useTranslations } from 'next-intl';
import { DataTable, useList, useListState, type Column } from '@/components/bo';
import { Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { PortalHeading, QuoteStatusBadge, useFormatters } from './portal-ui';
import { PORTAL, usePortalPath, type QuoteRow } from './portal-api';

const STATUSES = ['SENT', 'VIEWED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CONVERTED'] as const;

export function PortalQuotesView() {
  const t = useTranslations('bo.portal.quotes');
  const ts = useTranslations('bo.portal.quoteStatus');
  const path = usePortalPath();
  const f = useFormatters();
  const ls = useListState({ status: '' });
  const list = useList<QuoteRow>(PORTAL, '/portal/quotes', ls.params);

  const columns: Column<QuoteRow>[] = [
    {
      key: 'number',
      header: t('number'),
      cell: (r) => (
        <Link href={path(`/quotes/${r.id}`)} className="font-semibold text-brand-primary underline-offset-4 hover:underline" onClick={(e) => e.stopPropagation()}>
          {r.number}
        </Link>
      ),
    },
    { key: 'issued', header: t('issued'), hideBelow: 'md', cell: (r) => f.date(r.issueDate) },
    { key: 'valid', header: t('validUntil'), hideBelow: 'sm', cell: (r) => f.date(r.expiryDate) },
    { key: 'total', header: t('total'), align: 'right', className: 'tabular font-semibold', cell: (r) => f.money(r.total, r.currencyCode) },
    { key: 'status', header: t('status'), cell: (r) => <QuoteStatusBadge status={r.status} /> },
  ];

  return (
    <>
      <PortalHeading title={t('title')} subtitle={t('subtitle')} />
      <DataTable
        caption={t('caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => path(`/quotes/${r.id}`)}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <Select aria-label={t('filter')} value={String(ls.filters.status ?? '')} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem]">
            <option value="">{t('filterAll')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {ts(s)}
              </option>
            ))}
          </Select>
        }
      />
    </>
  );
}
