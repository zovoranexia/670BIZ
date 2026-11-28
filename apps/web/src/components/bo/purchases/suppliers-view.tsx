'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { DataTable, PageHeader, RowLink, StatusBadge, useCan, useList, useListState, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { useRouter } from '@/i18n/navigation';
import { formatMoney } from '@/lib/format';
import { SupplierFormSheet } from './supplier-form';
import { usePurchasingLookups } from './purchases-shared';

interface SupplierRow {
  id: string;
  code: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  paymentTermsDays: number | null;
  balanceOwed: string | null;
  overdue: string | null;
  openBills: number | null;
}

export function SuppliersView() {
  const t = useTranslations('bo.purchases.suppliers');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const canCreate = useCan('supplier:create');
  const ls = useListState({ status: '', owing: '' });
  const list = useList<SupplierRow>('suppliers', '/purchasing/suppliers', ls.params);
  const canBills = useCan('bill:read');
  const lookups = usePurchasingLookups('bills', canBills);
  const [creating, setCreating] = useState(false);
  const currency = lookups.data?.currency ?? 'USD';

  const cols: Column<SupplierRow>[] = [
    {
      key: 'name',
      header: t('columns.name'),
      cell: (s) => (
        <span>
          <RowLink href={`/app/purchases/suppliers/${s.id}`}>{s.name}</RowLink>
          {s.code ? <span className="block font-mono text-xs text-muted-foreground">{s.code}</span> : null}
        </span>
      ),
    },
    { key: 'email', header: tc('fields.email'), hideBelow: 'md', cell: (s) => s.email ?? '-' },
    { key: 'phone', header: tc('fields.phone'), hideBelow: 'lg', cell: (s) => s.phone ?? s.mobile ?? '-' },
    { key: 'terms', header: t('columns.terms'), hideBelow: 'lg', align: 'right', cell: (s) => (s.paymentTermsDays === null ? '-' : t('days', { count: s.paymentTermsDays })) },
    { key: 'status', header: tc('fields.status'), hideBelow: 'sm', cell: (s) => <StatusBadge status={s.status} label={t(`status.${s.status}`)} tone={s.status === 'BLOCKED' ? 'danger' : undefined} /> },
    {
      key: 'balance',
      header: t('columns.balanceOwed'),
      align: 'right',
      cell: (s) =>
        s.balanceOwed === null ? (
          '-'
        ) : (
          <span className="tabular">
            <span className={Number(s.balanceOwed) > 0 ? 'font-semibold' : 'text-muted-foreground'}>{formatMoney(s.balanceOwed, currency)}</span>
            {s.overdue && Number(s.overdue) > 0 ? <span className="block text-xs text-danger">{t('overdueAmount', { amount: formatMoney(s.overdue, currency) })}</span> : null}
          </span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" /> {t('new')}
            </Button>
          ) : null
        }
      />
      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(s) => s.id}
        rowHref={(s) => `/app/purchases/suppliers/${s.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
              <option value="">{t('allStatuses')}</option>
              <option value="ACTIVE">{t('status.ACTIVE')}</option>
              <option value="INACTIVE">{t('status.INACTIVE')}</option>
              <option value="BLOCKED">{t('status.BLOCKED')}</option>
            </Select>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={ls.filters.owing === 'true'} onChange={(e) => ls.setFilters({ owing: e.target.checked ? 'true' : '' })} /> {t('owingOnly')}
            </label>
          </>
        }
      />
      <SupplierFormSheet open={creating} onOpenChange={setCreating} onSaved={(id) => router.push(`/app/purchases/suppliers/${id}`)} />
    </>
  );
}
