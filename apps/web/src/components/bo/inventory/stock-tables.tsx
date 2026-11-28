'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/form';
import { DataTable, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { Link } from '@/i18n/navigation';
import { formatDateTime, formatMoney } from '@/lib/format';
import { formatQty, MOVEMENT_TYPES, useInventoryLookups } from './inventory-shared';

export interface Movement {
  id: string;
  type: (typeof MOVEMENT_TYPES)[number];
  quantity: string;
  unitCost: string;
  totalCost: string;
  balanceAfter: string;
  referenceType: string | null;
  referenceId: string | null;
  transferGroupId: string | null;
  reason: string | null;
  journalEntryId: string | null;
  movedAt: string;
  product: { id: string; sku: string; name: string; unit: string };
  warehouse: { id: string; name: string; code: string };
}
interface Level {
  id: string;
  product: { id: string; sku: string; name: string; unit: string; reorderLevel: string | null };
  warehouse: { id: string; name: string; code: string };
  quantity: string;
  averageCost: string;
  value: string;
}
interface LowRow {
  id: string;
  sku: string;
  name: string;
  unit: string;
  onHand: string;
  reorderLevel: string;
  reorderQuantity: string | null;
  shortfall: string;
  suggestedOrderQuantity: string;
}

/** Where a movement's source document lives, when we have a screen for it. */
function referenceHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  if (type === 'PurchaseOrder') return `/app/purchases/orders/${id}`;
  if (type === 'Bill') return `/app/purchases/bills/${id}`;
  if (type === 'Invoice') return `/app/sales/invoices/${id}`;
  return null;
}

export function StockMovementsTable({ fixed = {}, hideProduct = false }: { fixed?: { productId?: string; warehouseId?: string }; hideProduct?: boolean }) {
  const t = useTranslations('bo.inventory');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const lookups = useInventoryLookups();
  const ls = useListState({ warehouseId: '', type: '', from: '', to: '' });
  const list = useList<Movement>('stock', '/inventory/stock/movements', { ...ls.params, ...fixed });
  const cur = lookups.data?.currency ?? 'USD';

  const cols: Column<Movement>[] = [
    { key: 'movedAt', header: tc('fields.date'), cell: (m) => <span className="whitespace-nowrap text-xs">{formatDateTime(m.movedAt, locale)}</span> },
    ...(hideProduct
      ? []
      : [
          {
            key: 'product',
            header: t('stock.columns.product'),
            cell: (m: Movement) => (
              <span>
                <RowLink href={`/app/inventory/products/${m.product.id}`}>{m.product.name}</RowLink>
                <span className="block font-mono text-xs text-muted-foreground">{m.product.sku}</span>
              </span>
            ),
          } satisfies Column<Movement>,
        ]),
    { key: 'type', header: t('stock.columns.type'), cell: (m) => <Badge tone={Number(m.quantity) >= 0 ? 'success' : 'warning'}>{t(`stock.type.${m.type}`)}</Badge> },
    { key: 'warehouse', header: t('stock.columns.warehouse'), hideBelow: 'md', cell: (m) => m.warehouse.name },
    { key: 'quantity', header: t('stock.columns.change'), align: 'right', cell: (m) => <span className="tabular font-semibold">{Number(m.quantity) > 0 ? '+' : ''}{formatQty(m.quantity)}</span> },
    { key: 'balance', header: t('stock.columns.balance'), align: 'right', hideBelow: 'sm', cell: (m) => <span className="tabular">{formatQty(m.balanceAfter)}</span> },
    { key: 'unitCost', header: t('stock.columns.unitCost'), align: 'right', hideBelow: 'lg', cell: (m) => <span className="tabular">{formatMoney(m.unitCost, cur)}</span> },
    { key: 'totalCost', header: t('stock.columns.value'), align: 'right', hideBelow: 'lg', cell: (m) => <span className="tabular">{formatMoney(m.totalCost, cur)}</span> },
    {
      key: 'reference',
      header: t('stock.columns.reference'),
      hideBelow: 'md',
      cell: (m) => {
        const href = referenceHref(m.referenceType, m.referenceId);
        const label = m.reason ?? m.referenceType ?? '-';
        return href ? (
          <Link href={href} className="text-brand-primary hover:underline">
            {label}
          </Link>
        ) : (
          <span className="text-muted-foreground">{label}</span>
        );
      },
    },
  ];

  return (
    <DataTable
      caption={t('stock.tabs.movements')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(m) => m.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      search={hideProduct ? undefined : ls.search}
      onSearch={hideProduct ? undefined : ls.setSearch}
      emptyTitle={t('stock.noMovements')}
      toolbar={
        <>
          {fixed.warehouseId ? null : (
            <Select aria-label={t('stock.columns.warehouse')} value={ls.filters.warehouseId} onChange={(e) => ls.setFilters({ warehouseId: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
              <option value="">{t('stock.allWarehouses')}</option>
              {(lookups.data?.warehouses ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          )}
          <Select aria-label={t('stock.columns.type')} value={ls.filters.type} onChange={(e) => ls.setFilters({ type: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
            <option value="">{t('stock.allTypes')}</option>
            {MOVEMENT_TYPES.map((m) => (
              <option key={m} value={m}>
                {t(`stock.type.${m}`)}
              </option>
            ))}
          </Select>
          <Input type="date" aria-label={tc('fields.from')} value={ls.filters.from} onChange={(e) => ls.setFilters({ from: e.target.value })} className="h-9 w-auto" />
          <Input type="date" aria-label={tc('fields.to')} value={ls.filters.to} onChange={(e) => ls.setFilters({ to: e.target.value })} className="h-9 w-auto" />
        </>
      }
    />
  );
}

export function StockLevelsTable() {
  const t = useTranslations('bo.inventory');
  const lookups = useInventoryLookups();
  const ls = useListState({ warehouseId: '', lowOnly: '', hideZero: 'true' });
  const list = useList<Level>('stock', '/inventory/stock/levels', ls.params);
  const cur = lookups.data?.currency ?? 'USD';
  const cols: Column<Level>[] = [
    {
      key: 'product',
      header: t('stock.columns.product'),
      cell: (l) => (
        <span>
          <RowLink href={`/app/inventory/products/${l.product.id}`}>{l.product.name}</RowLink>
          <span className="block font-mono text-xs text-muted-foreground">{l.product.sku}</span>
        </span>
      ),
    },
    { key: 'warehouse', header: t('stock.columns.warehouse'), cell: (l) => l.warehouse.name },
    {
      key: 'quantity',
      header: t('stock.columns.quantity'),
      align: 'right',
      cell: (l) => (
        <span className="tabular">
          {formatQty(l.quantity)} <span className="text-xs text-muted-foreground">{l.product.unit}</span>
        </span>
      ),
    },
    { key: 'avg', header: t('stock.columns.averageCost'), align: 'right', hideBelow: 'sm', cell: (l) => <span className="tabular">{formatMoney(l.averageCost, cur)}</span> },
    { key: 'value', header: t('stock.columns.value'), align: 'right', cell: (l) => <span className="tabular font-semibold">{formatMoney(l.value, cur)}</span> },
  ];
  return (
    <DataTable
      caption={t('stock.tabs.levels')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(l) => l.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      search={ls.search}
      onSearch={ls.setSearch}
      searchPlaceholder={t('products.searchPlaceholder')}
      emptyTitle={t('stock.noLevels')}
      toolbar={
        <>
          <Select aria-label={t('stock.columns.warehouse')} value={ls.filters.warehouseId} onChange={(e) => ls.setFilters({ warehouseId: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
            <option value="">{t('stock.allWarehouses')}</option>
            {(lookups.data?.warehouses ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={ls.filters.hideZero === 'true'} onChange={(e) => ls.setFilters({ hideZero: e.target.checked ? 'true' : '' })} /> {t('stock.hideZero')}
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={ls.filters.lowOnly === 'true'} onChange={(e) => ls.setFilters({ lowOnly: e.target.checked ? 'true' : '' })} /> {t('products.filters.lowStockOnly')}
          </label>
        </>
      }
    />
  );
}

export function LowStockTable() {
  const t = useTranslations('bo.inventory');
  const canPo = useCan('purchase_order:create');
  const ls = useListState({});
  const list = useList<LowRow>('stock', '/inventory/stock/low', ls.params);
  const cols: Column<LowRow>[] = [
    {
      key: 'product',
      header: t('stock.columns.product'),
      cell: (r) => (
        <span>
          <RowLink href={`/app/inventory/products/${r.id}`}>{r.name}</RowLink>
          <span className="block font-mono text-xs text-muted-foreground">{r.sku}</span>
        </span>
      ),
    },
    { key: 'onHand', header: t('products.columns.onHand'), align: 'right', cell: (r) => <span className="tabular font-semibold text-warning">{formatQty(r.onHand)} {r.unit}</span> },
    { key: 'reorder', header: t('stock.columns.reorderLevel'), align: 'right', hideBelow: 'sm', cell: (r) => <span className="tabular">{formatQty(r.reorderLevel)}</span> },
    { key: 'shortfall', header: t('stock.columns.shortfall'), align: 'right', hideBelow: 'md', cell: (r) => <span className="tabular">{formatQty(r.shortfall)}</span> },
    { key: 'suggested', header: t('stock.columns.suggested'), align: 'right', cell: (r) => <span className="tabular">{formatQty(r.suggestedOrderQuantity)}</span> },
    ...(canPo
      ? [
          {
            key: 'order',
            header: '',
            align: 'right',
            cell: (r: LowRow) => (
              <Link href={`/app/purchases/orders?newFor=${r.id}`} className="text-sm text-brand-primary hover:underline">
                {t('stock.orderMore')}
              </Link>
            ),
          } satisfies Column<LowRow>,
        ]
      : []),
  ];
  return (
    <DataTable
      caption={t('stock.tabs.low')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(r) => r.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      search={ls.search}
      onSearch={ls.setSearch}
      searchPlaceholder={t('products.searchPlaceholder')}
      emptyTitle={t('stock.noLow')}
      emptyBody={t('stock.noLowBody')}
    />
  );
}
