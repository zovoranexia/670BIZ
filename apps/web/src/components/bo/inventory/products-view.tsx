'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, FolderTree, Plus, Upload } from 'lucide-react';
import { Can, DataTable, PageHeader, RowLink, StatusBadge, useCan, useList, useListState, useToast, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { formatMoney } from '@/lib/format';
import { CategoriesSheet } from './categories-sheet';
import { downloadCsv, formatQty, useInventoryLookups, type Product } from './inventory-shared';
import { ProductFormSheet } from './product-form';
import { ProductImportSheet } from './product-import';

export function ProductsView() {
  const t = useTranslations('bo.inventory');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const canCreate = useCan('product:create');
  const ls = useListState({ categoryId: '', type: '', status: '', lowStock: '', deleted: '' });
  const list = useList<Product>('products', '/inventory/products', ls.params);
  const lookups = useInventoryLookups();
  const currency = lookups.data?.currency ?? 'USD';
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [categories, setCategories] = useState(false);
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { page: _p, pageSize: _s, sort: _o, ...rest } = ls.params;
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(rest)) if (v !== '' && v !== undefined && v !== null) sp.set(k, String(v));
      await downloadCsv(`/inventory/products/export?${sp.toString()}`, 'products.csv');
    } catch {
      toast.error(tc('errors.generic'));
    } finally {
      setExporting(false);
    }
  };

  const cols: Column<Product>[] = [
    {
      key: 'sku',
      header: t('products.columns.sku'),
      sortable: true,
      cell: (p) => (
        <RowLink href={`/app/inventory/products/${p.id}`} className="font-mono text-xs">
          {p.sku}
        </RowLink>
      ),
    },
    {
      key: 'name',
      header: t('products.columns.name'),
      sortable: true,
      cell: (p) => (
        <span>
          {p.name}
          {p.barcode ? <span className="block text-xs text-muted-foreground">{p.barcode}</span> : null}
        </span>
      ),
    },
    { key: 'category', header: t('products.columns.category'), hideBelow: 'md', cell: (p) => p.category?.name ?? '-' },
    { key: 'type', header: t('products.columns.type'), hideBelow: 'lg', cell: (p) => t(`products.type.${p.type}`) },
    {
      key: 'onHand',
      header: t('products.columns.onHand'),
      align: 'right',
      cell: (p) =>
        p.trackInventory ? (
          <span className="inline-flex items-center justify-end gap-1.5">
            <span className="tabular">{formatQty(p.onHand)}</span> <span className="text-xs text-muted-foreground">{p.unit}</span>
            {p.lowStock ? <Badge tone="warning">{t('products.status.lowStock')}</Badge> : null}
          </span>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    { key: 'salePrice', header: t('products.columns.salePrice'), sortable: true, align: 'right', hideBelow: 'sm', cell: (p) => <span className="tabular">{formatMoney(p.salePrice, currency)}</span> },
    { key: 'costPrice', header: t('products.columns.costPrice'), sortable: true, align: 'right', hideBelow: 'lg', cell: (p) => <span className="tabular">{formatMoney(p.costPrice, currency)}</span> },
    {
      key: 'status',
      header: t('products.columns.status'),
      hideBelow: 'sm',
      cell: (p) => (p.deletedAt ? <StatusBadge status="CLOSED" label={t('products.status.deleted')} /> : <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} label={p.isActive ? tc('fields.active') : tc('fields.inactive')} />),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('products.title')}
        subtitle={t('products.subtitle')}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setCategories(true)}>
              <FolderTree className="h-4 w-4" aria-hidden="true" /> {t('products.categories')}
            </Button>
            <Can permission="product:create">
              <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                <Upload className="h-4 w-4" aria-hidden="true" /> {t('products.import')}
              </Button>
            </Can>
            <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting}>
              <Download className="h-4 w-4" aria-hidden="true" /> {tc('actions.exportCsv')}
            </Button>
            {canCreate ? (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" /> {t('products.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <DataTable
        caption={t('products.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(p) => p.id}
        rowHref={(p) => `/app/inventory/products/${p.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('products.searchPlaceholder')}
        sort={ls.sort}
        onSort={ls.toggleSort}
        emptyTitle={t('products.empty')}
        emptyBody={t('products.emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('products.columns.category')} value={ls.filters.categoryId} onChange={(e) => ls.setFilters({ categoryId: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
              <option value="">{t('products.filters.allCategories')}</option>
              {(lookups.data?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select aria-label={t('products.columns.type')} value={ls.filters.type} onChange={(e) => ls.setFilters({ type: e.target.value })} className="h-9 w-auto min-w-[8rem] py-0">
              <option value="">{t('products.filters.allTypes')}</option>
              <option value="PRODUCT">{t('products.type.PRODUCT')}</option>
              <option value="SERVICE">{t('products.type.SERVICE')}</option>
            </Select>
            <Select aria-label={t('products.columns.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[8rem] py-0">
              <option value="">{t('products.filters.allStatuses')}</option>
              <option value="active">{tc('fields.active')}</option>
              <option value="inactive">{tc('fields.inactive')}</option>
            </Select>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={ls.filters.lowStock === 'true'} onChange={(e) => ls.setFilters({ lowStock: e.target.checked ? 'true' : '' })} /> {t('products.filters.lowStockOnly')}
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={ls.filters.deleted === 'true'} onChange={(e) => ls.setFilters({ deleted: e.target.checked ? 'true' : '' })} /> {t('products.showDeleted')}
            </label>
          </>
        }
      />
      <ProductFormSheet open={creating} onOpenChange={setCreating} />
      <ProductImportSheet open={importing} onOpenChange={setImporting} />
      <CategoriesSheet open={categories} onOpenChange={setCategories} />
    </>
  );
}

