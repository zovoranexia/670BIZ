'use client';

import { useLocale, useTranslations } from 'next-intl';
import { formatDate, formatMoney } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useList, useListState, type Column } from '@/components/bo';
import { ORDER_KINDS, ORDER_STATUSES, ORDER_TONE, type OrderRow } from './orders-shared';

const selectClass = 'h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function OrdersView() {
  const t = useTranslations('bo.platform.orders');
  const locale = useLocale();
  const ls = useListState({ status: '', kind: '' }, 25);
  const list = useList<OrderRow>('platform', '/licensing/orders', ls.params);

  const columns: Column<OrderRow>[] = [
    { key: 'number', header: t('columns.number'), cell: (r) => <RowLink href={`/app/platform/orders/${r.id}`}>{r.number}</RowLink> },
    { key: 'customer', header: t('columns.customer'), cell: (r) => <div className="min-w-0"><p className="truncate font-medium">{r.contact.name}</p>{r.contact.email ? <p className="truncate text-xs text-muted-foreground">{r.contact.email}</p> : null}</div> },
    { key: 'plan', header: t('columns.plan'), hideBelow: 'md', cell: (r) => <div><p>{r.plan.name}</p><p className="text-xs text-muted-foreground">{t(`kind.${r.kind}` as 'kind.NEW')}</p></div> },
    { key: 'status', header: t('columns.status'), cell: (r) => <StatusBadge status={r.status} tone={ORDER_TONE[r.status]} label={t(`status.${r.status}` as 'status.PAID')} /> },
    { key: 'total', header: t('columns.total'), align: 'right', cell: (r) => <span className="tabular font-semibold">{formatMoney(r.total, r.currencyCode)}</span> },
    {
      key: 'invoice',
      header: t('columns.invoice'),
      hideBelow: 'lg',
      cell: (r) => (r.invoice ? <div><RowLink href={`/app/sales/invoices/${r.invoice.id}`}>{r.invoice.number}</RowLink><p className="text-xs text-muted-foreground">{t(`invoiceStatus.${r.invoice.status}` as 'invoiceStatus.PAID')}</p></div> : <span className="text-muted-foreground">-</span>),
    },
    { key: 'createdAt', header: t('columns.created'), hideBelow: 'sm', cell: (r) => <span className="tabular text-muted-foreground">{formatDate(r.createdAt, locale)}</span> },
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
        rowHref={(r) => `/app/platform/orders/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        toolbar={
          <>
            <select aria-label={t('filters.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className={selectClass}>
              <option value="">{t('filters.allStatuses')}</option>
              {ORDER_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}` as 'status.PAID')}</option>)}
            </select>
            <select aria-label={t('filters.kind')} value={ls.filters.kind} onChange={(e) => ls.setFilters({ kind: e.target.value })} className={selectClass}>
              <option value="">{t('filters.allKinds')}</option>
              {ORDER_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}` as 'kind.NEW')}</option>)}
            </select>
          </>
        }
      />
    </div>
  );
}
