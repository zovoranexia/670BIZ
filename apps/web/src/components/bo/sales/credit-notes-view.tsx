'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { DataTable, PageHeader, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { ContactPicker, CREDIT_STATUSES, SalesStatus, useFmt, type ContactLite } from './sales-shared';

interface CreditRow {
  id: string;
  number: string;
  status: string;
  issueDate: string;
  reason: string | null;
  total: string;
  balance: string;
  currencyCode: string;
  contact: { id: string; name: string };
}

export function CreditNotesView() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const canCreate = useCan('credit_note:create');
  const ls = useListState({ status: '', contactId: '' });
  const [contact, setContact] = useState<ContactLite | null>(null);
  const list = useList<CreditRow>('credit-notes', '/credit-notes', ls.params);

  const cols: Column<CreditRow>[] = [
    { key: 'number', header: t('credits.col.number'), cell: (r) => <RowLink href={`/app/sales/credit-notes/${r.id}`}>{r.status === 'DRAFT' ? t('credits.draft') : r.number}</RowLink> },
    { key: 'customer', header: tc('fields.customer'), cell: (r) => <span className="block max-w-[16rem] truncate">{r.contact.name}</span> },
    { key: 'date', header: tc('fields.date'), cell: (r) => fmt.date(r.issueDate), hideBelow: 'md' },
    { key: 'reason', header: t('credits.reason'), cell: (r) => <span className="block max-w-[14rem] truncate text-muted-foreground">{r.reason ?? '-'}</span>, hideBelow: 'lg' },
    { key: 'status', header: tc('fields.status'), cell: (r) => <SalesStatus status={r.status} /> },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (r) => <span className="tabular">{fmt.money(r.total, r.currencyCode)}</span> },
    { key: 'balance', header: t('credits.available'), align: 'right', hideBelow: 'sm', cell: (r) => <span className="tabular">{fmt.money(r.balance, r.currencyCode)}</span> },
  ];

  return (
    <div>
      <PageHeader
        title={t('credits.title')}
        subtitle={t('credits.subtitle')}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/app/sales/credit-notes/new">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('credits.new')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('credits.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/sales/credit-notes/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('credits.searchPlaceholder')}
        emptyTitle={t('credits.empty')}
        toolbar={
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Label htmlFor="cn-f-customer" className="mb-1 text-xs">
                {tc('fields.customer')}
              </Label>
              <ContactPicker
                id="cn-f-customer"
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
              <Label htmlFor="cn-f-status" className="mb-1 text-xs">
                {tc('fields.status')}
              </Label>
              <Select id="cn-f-status" className="h-9 w-44" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
                <option value="">{tc('fields.all')}</option>
                {CREDIT_STATUSES.map((s) => (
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
