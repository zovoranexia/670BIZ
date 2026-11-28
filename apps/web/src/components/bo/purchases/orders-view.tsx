'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { DataTable, PageHeader, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { useRouter } from '@/i18n/navigation';
import { formatDate, formatMoney } from '@/lib/format';
import { api } from '@/lib/http';
import type { Product } from '../inventory/inventory-shared';
import { OrderFormSheet } from './order-form';
import { DocStatus, usePurchasingLookups, type OrderRow, type PoStatus } from './purchases-shared';

const STATUSES: PoStatus[] = ['DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED', 'CLOSED', 'CANCELLED'];

export function OrdersView() {
  const t = useTranslations('bo.purchases.orders');
  const tc = useTranslations('bo.common');
  const ts = useTranslations('bo.purchases.status');
  const locale = useLocale();
  const router = useRouter();
  const canCreate = useCan('purchase_order:create');
  const ls = useListState({ status: '', supplierId: '' });
  const list = useList<OrderRow>('purchase-orders', '/purchasing/orders', ls.params);
  const lookups = usePurchasingLookups('orders');
  const [creating, setCreating] = useState(false);
  const [seed, setSeed] = useState<Product | null>(null);

  // Deep link from the low-stock list: /app/purchases/orders?newFor=<productId> opens the form with that product.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('newFor');
    if (!id || !canCreate) return;
    window.history.replaceState(null, '', window.location.pathname);
    void api<Product>(`/inventory/products/${id}`)
      .then((p) => setSeed(p))
      .catch(() => undefined)
      .finally(() => setCreating(true));
  }, [canCreate]);

  const cols: Column<OrderRow>[] = [
    { key: 'number', header: t('columns.number'), sortable: true, cell: (o) => <RowLink href={`/app/purchases/orders/${o.id}`}>{o.number}</RowLink> },
    { key: 'supplier', header: tc('fields.supplier'), cell: (o) => o.supplier.name },
    { key: 'orderDate', header: t('columns.orderDate'), sortable: true, hideBelow: 'sm', cell: (o) => formatDate(o.orderDate, locale) },
    { key: 'expected', header: t('columns.expected'), hideBelow: 'lg', cell: (o) => (o.expectedDate ? formatDate(o.expectedDate, locale) : '-') },
    { key: 'status', header: tc('fields.status'), cell: (o) => <DocStatus kind="po" status={o.status} /> },
    { key: 'total', header: tc('fields.total'), sortable: true, align: 'right', cell: (o) => <span className="tabular">{formatMoney(o.total, o.currencyCode)}</span> },
  ];

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => (setSeed(null), setCreating(true))}>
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
        rowKey={(o) => o.id}
        rowHref={(o) => `/app/purchases/orders/${o.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        sort={ls.sort}
        onSort={ls.toggleSort}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
              <option value="">{t('allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ts(`po.${s}`)}
                </option>
              ))}
            </Select>
            <Select aria-label={tc('fields.supplier')} value={ls.filters.supplierId} onChange={(e) => ls.setFilters({ supplierId: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
              <option value="">{t('allSuppliers')}</option>
              {(lookups.data?.suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </>
        }
      />
      <OrderFormSheet open={creating} onOpenChange={setCreating} initial={{ product: seed }} onSaved={(id) => router.push(`/app/purchases/orders/${id}`)} />
    </>
  );
}
