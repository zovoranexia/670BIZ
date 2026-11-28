'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { DataTable, useList, useListState, type Column } from '@/components/bo';
import { Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { InvoiceStatusBadge, PortalHeading, useFormatters } from './portal-ui';
import { PORTAL, usePortalPath, type InvoiceRow } from './portal-api';

type View = 'all' | 'open' | 'paid';

export function PortalInvoicesView() {
  const t = useTranslations('bo.portal.invoices');
  const path = usePortalPath();
  const f = useFormatters();
  const ls = useListState();
  const [view, setView] = useState<View>('all');
  const params = { ...ls.params, open: view === 'open' ? 'true' : undefined, status: view === 'paid' ? 'PAID' : undefined };
  const list = useList<InvoiceRow>(PORTAL, '/portal/invoices', params);

  const columns: Column<InvoiceRow>[] = [
    {
      key: 'number',
      header: t('number'),
      cell: (r) => (
        <Link href={path(`/invoices/${r.id}`)} className="font-semibold text-brand-primary underline-offset-4 hover:underline" onClick={(e) => e.stopPropagation()}>
          {r.number}
        </Link>
      ),
    },
    { key: 'issued', header: t('issued'), hideBelow: 'md', cell: (r) => f.date(r.issueDate) },
    { key: 'due', header: t('due'), hideBelow: 'sm', cell: (r) => f.date(r.dueDate) },
    { key: 'total', header: t('total'), align: 'right', hideBelow: 'md', className: 'tabular', cell: (r) => f.money(r.total, r.currencyCode) },
    { key: 'balance', header: t('balance'), align: 'right', className: 'tabular font-semibold', cell: (r) => f.money(r.balanceDue, r.currencyCode) },
    { key: 'status', header: t('status'), cell: (r) => <InvoiceStatusBadge status={r.status} overdue={r.overdue} /> },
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
        rowHref={(r) => path(`/invoices/${r.id}`)}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <Select
            aria-label={t('filter')}
            value={view}
            onChange={(e) => {
              setView(e.target.value as View);
              ls.setPage(1);
            }}
            className="h-9 w-auto min-w-[9rem]"
          >
            <option value="all">{t('filterAll')}</option>
            <option value="open">{t('filterOpen')}</option>
            <option value="paid">{t('filterPaid')}</option>
          </Select>
        }
      />
    </>
  );
}
