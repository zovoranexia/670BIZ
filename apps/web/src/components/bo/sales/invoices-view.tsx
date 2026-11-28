'use client';

import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/form';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/utils';
import { DataTable, PageHeader, RowLink, StatCard, toQuery, useCan, useList, useListState, useResource, type Column } from '@/components/bo';
import { ContactPicker, INVOICE_STATUSES, isOverdue, SalesStatus, useFmt, useSalesOptions, type ContactLite, type InvoiceRow } from './sales-shared';
import { useState } from 'react';

export interface InvoiceStats {
  counts: Record<string, number>;
  outstanding: string;
  overdue: string;
  overdueCount: number;
  paid: string;
  draft: string;
}

export function InvoicesView() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const canCreate = useCan('invoice:create');
  const options = useSalesOptions();
  const currency = options.data?.currencyCode ?? 'USD';
  const ls = useListState({ status: '', contactId: '', from: '', to: '' });
  const [contact, setContact] = useState<ContactLite | null>(null);
  const list = useList<InvoiceRow>('invoices', '/invoices', ls.params);
  const stats = useResource<InvoiceStats>('sales-stats', `/sales/invoice-stats${toQuery({ contactId: ls.filters.contactId, from: ls.filters.from, to: ls.filters.to })}`);
  const count = (s: string) => stats.data?.counts[s] ?? 0;

  const cols: Column<InvoiceRow>[] = [
    { key: 'number', header: t('invoices.col.number'), cell: (r) => <RowLink href={`/app/sales/invoices/${r.id}`}>{r.number}</RowLink> },
    {
      key: 'customer',
      header: tc('fields.customer'),
      cell: (r) => (
        <div className="min-w-0">
          <span className="block max-w-[16rem] truncate">{r.contact.name}</span>
          {r.source === 'POS' ? <span className="text-xs text-muted-foreground">{t('invoices.sourcePos')}</span> : null}
        </div>
      ),
    },
    { key: 'issue', header: t('form.issueDate'), cell: (r) => fmt.date(r.issueDate), hideBelow: 'md' },
    {
      key: 'due',
      header: tc('fields.dueDate'),
      hideBelow: 'sm',
      cell: (r) => <span className={cn(isOverdue(r) && 'font-semibold text-danger')}>{fmt.date(r.dueDate)}</span>,
    },
    { key: 'status', header: tc('fields.status'), cell: (r) => <SalesStatus status={r.status} overdue={isOverdue(r)} /> },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (r) => <span className="tabular">{fmt.money(r.total, r.currencyCode)}</span> },
    {
      key: 'balance',
      header: tc('fields.balance'),
      align: 'right',
      hideBelow: 'sm',
      cell: (r) => <span className={cn('tabular', isOverdue(r) && 'font-semibold text-danger')}>{fmt.money(r.balanceDue, r.currencyCode)}</span>,
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('invoices.title')}
        subtitle={t('invoices.subtitle')}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/app/sales/invoices/new">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('invoices.new')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t('invoices.totalsStrip')}>
        <StatCard label={t('invoices.stats.outstanding')} value={stats.data ? fmt.money(stats.data.outstanding, currency) : undefined} loading={stats.isLoading} />
        <StatCard label={t('invoices.stats.overdue')} value={stats.data ? fmt.money(stats.data.overdue, currency) : undefined} hint={stats.data ? t('invoices.stats.overdueCount', { count: stats.data.overdueCount }) : undefined} loading={stats.isLoading} tone={stats.data && stats.data.overdueCount > 0 ? 'danger' : 'default'} />
        <StatCard label={t('invoices.stats.paid')} value={stats.data ? fmt.money(stats.data.paid, currency) : undefined} loading={stats.isLoading} tone="success" />
        <StatCard label={t('invoices.stats.draft')} value={stats.data ? fmt.money(stats.data.draft, currency) : undefined} loading={stats.isLoading} />
      </div>
      <Tabs value={ls.filters.status || 'ALL'} onValueChange={(v) => ls.setFilters({ status: v === 'ALL' ? '' : v })} className="mb-3 overflow-x-auto">
        <TabsList aria-label={t('invoices.statusTabs')}>
          <TabsTrigger value="ALL">
            {tc('fields.all')} ({count('ALL')})
          </TabsTrigger>
          {INVOICE_STATUSES.filter((s) => s !== 'OVERDUE' || count('OVERDUE') > 0).map((s) => (
            <TabsTrigger key={s} value={s}>
              {t(`status.${s}` as 'status.PAID')} ({count(s)})
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DataTable
        caption={t('invoices.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/sales/invoices/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('invoices.searchPlaceholder')}
        emptyTitle={t('invoices.empty')}
        emptyAction={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/app/sales/invoices/new">{t('invoices.new')}</Link>
            </Button>
          ) : undefined
        }
        toolbar={
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Label htmlFor="inv-filter-customer" className="mb-1 text-xs">
                {tc('fields.customer')}
              </Label>
              <ContactPicker
                id="inv-filter-customer"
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
              <Label htmlFor="inv-filter-from" className="mb-1 text-xs">
                {tc('fields.from')}
              </Label>
              <Input id="inv-filter-from" type="date" className="h-9 w-40" value={ls.filters.from} max={ls.filters.to || undefined} onChange={(e) => ls.setFilters({ from: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="inv-filter-to" className="mb-1 text-xs">
                {tc('fields.to')}
              </Label>
              <Input id="inv-filter-to" type="date" className="h-9 w-40" value={ls.filters.to} min={ls.filters.from || undefined} onChange={(e) => ls.setFilters({ to: e.target.value })} />
            </div>
          </div>
        }
      />
    </div>
  );
}
