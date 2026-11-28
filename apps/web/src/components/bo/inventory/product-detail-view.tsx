'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Boxes, Coins, Pencil, RotateCcw, Tag, Trash2 } from 'lucide-react';
import { ErrorState, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDate, formatMoney } from '@/lib/format';
import { api } from '@/lib/http';
import { formatQty, useInventoryLookups, type Product } from './inventory-shared';
import { ProductFormSheet } from './product-form';
import { StockMovementsTable } from './stock-tables';

interface WhereUsed {
  invoices?: { lineId: string; quantity: string; unitPrice: string; invoiceId: string; number: string; status: string; issueDate: string; currencyCode: string; customer: { id: string; name: string } }[];
  purchaseOrders?: { lineId: string; quantity: string; receivedQuantity: string; unitCost: string; purchaseOrderId: string; number: string; status: string; orderDate: string; supplier: { id: string; name: string } }[];
  bills?: { lineId: string; quantity: string; unitCost: string; billId: string; number: string; status: string; billDate: string; supplier: { id: string; name: string } }[];
}
interface ProductDetail extends Product {
  taxRate: { id: string; name: string; ratePercent: string } | null;
  incomeAccount: { code: string; name: string } | null;
  expenseAccount: { code: string; name: string } | null;
  inventoryAccount: { code: string; name: string } | null;
  stock: { warehouse: { id: string; name: string; code: string; isActive: boolean; isDefault: boolean }; quantity: string; averageCost: string; value: string }[];
  onHand: string;
  stockValue: string;
  whereUsed: WhereUsed;
}

export function ProductDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.inventory');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const canUpdate = useCan('product:update');
  const canDelete = useCan('product:delete');
  const canStock = useCan('stock:read');
  const lookups = useInventoryLookups();
  const currency = lookups.data?.currency ?? 'USD';
  const q = useResource<ProductDetail>('products', `/inventory/products/${id}`);
  const [editing, setEditing] = useState(false);

  const remove = useApiMutation<void>({
    resource: ['products', 'stock'],
    mutationFn: () => api(`/inventory/products/${id}`, { method: 'DELETE' }),
    successMessage: t('products.toast.deleted'),
    onSuccess: () => router.push('/app/inventory/products'),
  });
  const restore = useApiMutation<void>({ resource: ['products', 'stock'], mutationFn: () => api(`/inventory/products/${id}/restore`, { method: 'POST' }), successMessage: t('products.toast.restored') });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  if (!p)
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  const money = (v: string) => formatMoney(v, currency);
  const deleted = !!p.deletedAt;
  const margin = Number(p.salePrice) > 0 ? ((Number(p.salePrice) - Number(p.costPrice)) / Number(p.salePrice)) * 100 : null;

  return (
    <div className="space-y-5">
      <Link href="/app/inventory/products" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t('products.title')}
      </Link>
      <PageHeader
        title={p.name}
        subtitle={`${p.sku}${p.barcode ? ` · ${p.barcode}` : ''}`}
        actions={
          <>
            {deleted ? <StatusBadge status="CLOSED" label={t('products.status.deleted')} /> : <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} label={p.isActive ? tc('fields.active') : tc('fields.inactive')} />}
            {p.lowStock ? <Badge tone="warning">{t('products.status.lowStock')}</Badge> : null}
            {canUpdate && deleted ? (
              <Button variant="outline" size="sm" onClick={() => restore.mutate()} disabled={restore.isPending}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t('products.restore')}
              </Button>
            ) : null}
            {canUpdate && !deleted ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> {tc('actions.edit')}
              </Button>
            ) : null}
            {canDelete && !deleted ? (
              <Button
                variant="outline"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('products.deleteTitle'), body: t('products.deleteBody') })) remove.mutate();
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('detail.onHand')} value={p.trackInventory ? `${formatQty(p.onHand)} ${p.unit}` : t('detail.notTracked')} icon={Boxes} tone={p.lowStock ? 'warning' : 'default'} hint={p.trackInventory && p.reorderLevel ? t('detail.reorderAt', { qty: formatQty(p.reorderLevel) }) : undefined} />
        <StatCard label={t('detail.stockValue')} value={p.trackInventory ? money(p.stockValue) : '-'} icon={Coins} hint={t('detail.atAverageCost')} />
        <StatCard label={t('products.columns.salePrice')} value={money(p.salePrice)} icon={Tag} />
        <StatCard label={t('products.columns.costPrice')} value={money(p.costPrice)} hint={margin !== null ? t('detail.margin', { pct: margin.toFixed(1) }) : undefined} />
      </div>

      <Tabs defaultValue="overview">
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">{t('detail.tabs.overview')}</TabsTrigger>
          {p.trackInventory ? <TabsTrigger value="stock">{t('detail.tabs.stock')}</TabsTrigger> : null}
          {p.trackInventory && canStock ? <TabsTrigger value="history">{t('detail.tabs.history')}</TabsTrigger> : null}
          <TabsTrigger value="used">{t('detail.tabs.whereUsed')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="p-4 pb-2">
                <CardTitle className="text-base">{t('products.form.general')}</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-2">
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                  <Row label={t('products.form.type')} value={t(`products.type.${p.type}`)} />
                  <Row label={t('products.form.category')} value={p.category?.name ?? '-'} />
                  <Row label={t('products.form.unit')} value={p.unit} />
                  <Row label={t('products.form.taxRate')} value={p.taxRate ? `${p.taxRate.name}` : '-'} />
                  <Row label={t('products.form.sellable')} value={p.isSellable ? tc('actions.yes') : tc('actions.no')} />
                  <Row label={t('products.form.purchasable')} value={p.isPurchasable ? tc('actions.yes') : tc('actions.no')} />
                  <Row label={t('products.form.description')} value={p.description || '-'} />
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="p-4 pb-2">
                <CardTitle className="text-base">{t('products.form.accounting')}</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-2">
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                  <Row label={t('products.form.incomeAccount')} value={p.incomeAccount ? `${p.incomeAccount.code} ${p.incomeAccount.name}` : t('products.form.defaultAccount')} />
                  <Row label={t('products.form.expenseAccount')} value={p.expenseAccount ? `${p.expenseAccount.code} ${p.expenseAccount.name}` : t('products.form.defaultAccount')} />
                  {p.type === 'PRODUCT' ? <Row label={t('products.form.inventoryAccount')} value={p.inventoryAccount ? `${p.inventoryAccount.code} ${p.inventoryAccount.name}` : t('products.form.defaultAccount')} /> : null}
                  {p.trackInventory ? <Row label={t('products.form.reorderLevel')} value={formatQty(p.reorderLevel)} /> : null}
                  {p.trackInventory ? <Row label={t('products.form.reorderQuantity')} value={formatQty(p.reorderQuantity)} /> : null}
                </dl>
              </CardContent>
            </Card>
            {p.translations && Object.keys(p.translations).length ? (
              <Card className="lg:col-span-2">
                <CardHeader className="p-4 pb-2">
                  <CardTitle className="text-base">{t('products.form.translations')}</CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-2">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                    {(['pt', 'tet', 'id'] as const).map((l) => (p.translations?.[l] ? <Row key={l} label={t(`locales.${l}`)} value={[p.translations[l]?.name, p.translations[l]?.description].filter(Boolean).join(' - ')} /> : null))}
                  </dl>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </TabsContent>

        {p.trackInventory ? (
          <TabsContent value="stock">
            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full min-w-[28rem] text-sm">
                <caption className="sr-only">{t('detail.tabs.stock')}</caption>
                <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 text-left">{t('stock.columns.warehouse')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right">{t('stock.columns.quantity')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right">{t('stock.columns.averageCost')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right">{t('stock.columns.value')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {p.stock.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                        {t('detail.noStock')}
                      </td>
                    </tr>
                  ) : (
                    p.stock.map((s) => (
                      <tr key={s.warehouse.id}>
                        <td className="px-3 py-2.5">
                          {s.warehouse.name} <span className="text-xs text-muted-foreground">{s.warehouse.code}</span>
                        </td>
                        <td className="tabular px-3 py-2.5 text-right">{formatQty(s.quantity)}</td>
                        <td className="tabular px-3 py-2.5 text-right">{money(s.averageCost)}</td>
                        <td className="tabular px-3 py-2.5 text-right">{money(s.value)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {p.stock.length ? (
                  <tfoot className="border-t border-border-strong font-semibold">
                    <tr>
                      <th scope="row" className="px-3 py-2.5 text-left">{tc('fields.total')}</th>
                      <td className="tabular px-3 py-2.5 text-right">{formatQty(p.onHand)}</td>
                      <td />
                      <td className="tabular px-3 py-2.5 text-right">{money(p.stockValue)}</td>
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </TabsContent>
        ) : null}

        {p.trackInventory && canStock ? (
          <TabsContent value="history">
            <StockMovementsTable fixed={{ productId: id }} hideProduct />
          </TabsContent>
        ) : null}

        <TabsContent value="used">
          <div className="space-y-4">
            {p.whereUsed.invoices ? (
              <UsedTable
                title={t('detail.usedInvoices')}
                empty={t('detail.neverUsed')}
                head={[tc('fields.reference'), tc('fields.customer'), tc('fields.date'), tc('fields.quantity'), tc('fields.price')]}
                rows={p.whereUsed.invoices.map((r) => ({ key: r.lineId, href: `/app/sales/invoices/${r.invoiceId}`, cells: [r.number, r.customer.name, formatDate(r.issueDate, locale), formatQty(r.quantity), formatMoney(r.unitPrice, r.currencyCode)] }))}
              />
            ) : null}
            {p.whereUsed.purchaseOrders ? (
              <UsedTable
                title={t('detail.usedOrders')}
                empty={t('detail.neverUsed')}
                head={[tc('fields.reference'), tc('fields.supplier'), tc('fields.date'), tc('fields.quantity'), t('detail.received')]}
                rows={p.whereUsed.purchaseOrders.map((r) => ({ key: r.lineId, href: `/app/purchases/orders/${r.purchaseOrderId}`, cells: [r.number, r.supplier.name, formatDate(r.orderDate, locale), formatQty(r.quantity), formatQty(r.receivedQuantity)] }))}
              />
            ) : null}
            {p.whereUsed.bills ? (
              <UsedTable
                title={t('detail.usedBills')}
                empty={t('detail.neverUsed')}
                head={[tc('fields.reference'), tc('fields.supplier'), tc('fields.date'), tc('fields.quantity'), t('products.columns.costPrice')]}
                rows={p.whereUsed.bills.map((r) => ({ key: r.lineId, href: `/app/purchases/bills/${r.billId}`, cells: [r.number, r.supplier.name, formatDate(r.billDate, locale), formatQty(r.quantity), money(r.unitCost)] }))}
              />
            ) : null}
            {!p.whereUsed.invoices && !p.whereUsed.purchaseOrders && !p.whereUsed.bills ? <p className="text-sm text-muted-foreground">{t('detail.noUsageAccess')}</p> : null}
          </div>
        </TabsContent>
      </Tabs>

      <ProductFormSheet open={editing} onOpenChange={setEditing} product={p} />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}

function UsedTable({ title, head, rows, empty }: { title: string; head: string[]; rows: { key: string; href: string; cells: string[] }[]; empty: string }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full min-w-[28rem] text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              {head.map((h, i) => (
                <th key={h + i} scope="col" className={`px-3 py-2.5 ${i >= 3 ? 'text-right' : 'text-left'}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={head.length} className="px-3 py-5 text-center text-muted-foreground">
                  {empty}
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.key}>
                  {r.cells.map((c, i) => (
                    <td key={i} className={`px-3 py-2.5 ${i >= 3 ? 'tabular text-right' : ''}`}>
                      {i === 0 ? <RowLink href={r.href}>{c}</RowLink> : c}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

