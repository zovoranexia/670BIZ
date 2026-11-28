'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { DataTable, PageHeader, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { ContactPicker, QUOTE_STATUSES, SalesStatus, useFmt, type ContactLite } from './sales-shared';

interface QuoteRow {
  id: string;
  number: string;
  status: string;
  issueDate: string;
  expiryDate: string | null;
  total: string;
  currencyCode: string;
  contact: { id: string; name: string };
}

export function QuotesView() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const canCreate = useCan('quote:create');
  const ls = useListState({ status: '', contactId: '' });
  const [contact, setContact] = useState<ContactLite | null>(null);
  const list = useList<QuoteRow>('quotes', '/quotes', ls.params);
  const today = new Date().toISOString().slice(0, 10);

  const cols: Column<QuoteRow>[] = [
    { key: 'number', header: t('quotes.col.number'), cell: (r) => <RowLink href={`/app/sales/quotes/${r.id}`}>{r.number}</RowLink> },
    { key: 'customer', header: tc('fields.customer'), cell: (r) => <span className="block max-w-[16rem] truncate">{r.contact.name}</span> },
    { key: 'issue', header: t('form.issueDate'), cell: (r) => fmt.date(r.issueDate), hideBelow: 'md' },
    {
      key: 'expiry',
      header: t('quotes.expiryDate'),
      hideBelow: 'sm',
      cell: (r) => (r.expiryDate ? <span className={r.expiryDate.slice(0, 10) < today && ['SENT', 'VIEWED'].includes(r.status) ? 'font-semibold text-danger' : ''}>{fmt.date(r.expiryDate)}</span> : '-'),
    },
    { key: 'status', header: tc('fields.status'), cell: (r) => <SalesStatus status={r.status} /> },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (r) => <span className="tabular">{fmt.money(r.total, r.currencyCode)}</span> },
  ];

  return (
    <div>
      <PageHeader
        title={t('quotes.title')}
        subtitle={t('quotes.subtitle')}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/app/sales/quotes/new">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('quotes.new')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('quotes.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/sales/quotes/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('quotes.searchPlaceholder')}
        emptyTitle={t('quotes.empty')}
        toolbar={
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Label htmlFor="q-f-customer" className="mb-1 text-xs">
                {tc('fields.customer')}
              </Label>
              <ContactPicker
                id="q-f-customer"
                value={contact}
                onChange={(c) => {
                  setContact(c);
                  ls.setFilters({ contactId: c?.id ?? '' });
                }}
                placeholder={tc('fields.all')}
                className="[&_input]:h-9"
              />
            </div>
            <div>
              <Label htmlFor="q-f-status" className="mb-1 text-xs">
                {tc('fields.status')}
              </Label>
              <Select id="q-f-status" className="h-9 w-44" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
                <option value="">{tc('fields.all')}</option>
                {QUOTE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}` as 'status.PAID')}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        }
      />
    </div>
  );
}
