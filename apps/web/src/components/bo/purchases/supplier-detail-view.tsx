'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, FileText, HandCoins, Mail, Pencil, Phone, ShoppingCart, Trash2 } from 'lucide-react';
import { ErrorState, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDate, formatMoney } from '@/lib/format';
import { api } from '@/lib/http';
import { BillFormSheet } from './bill-form';
import { OrderFormSheet } from './order-form';
import { PaymentSheet } from './payment-sheet';
import { DocStatus, usePurchasingLookups } from './purchases-shared';
import { SupplierFormSheet, type SupplierFields } from './supplier-form';

interface Summary {
  supplier: SupplierFields & { website: string | null; tags: string[]; isCustomer: boolean; currencyCode: string | null; addresses: { id: string; type: string; line1: string; line2: string | null; city: string | null; state: string | null; postalCode: string | null; country: string | null; isDefault: boolean }[] };
  balanceOwed: string | null;
  overdue?: string;
  openBills?: number;
  totalBilled?: string;
  totalPaid?: string;
  bills?: { id: string; number: string; supplierInvoiceNumber: string | null; status: string; effectiveStatus: string; billDate: string; dueDate: string; total: string; balanceDue: string; currencyCode: string }[];
  orders?: { id: string; number: string; status: string; orderDate: string; expectedDate: string | null; total: string; currencyCode: string }[];
  payments?: { id: string; number: string; method: string; status: string; paymentDate: string; amount: string; reference: string | null; currencyCode: string }[];
}

function MiniTable({ caption, head, rows, empty }: { caption: string; head: string[]; rows: { key: string; cells: React.ReactNode[] }[]; empty: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full min-w-[30rem] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            {head.map((h, i) => (
              <th key={h + i} scope="col" className={`px-3 py-2.5 ${i === head.length - 1 ? 'text-right' : 'text-left'}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={head.length} className="px-3 py-6 text-center text-muted-foreground">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.key}>
                {r.cells.map((c, i) => (
                  <td key={i} className={`px-3 py-2.5 ${i === r.cells.length - 1 ? 'tabular text-right' : ''}`}>
                    {c}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function SupplierDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.purchases.suppliers');
  const tc = useTranslations('bo.common');
  const tp = useTranslations('bo.purchases.payment');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const can = { update: useCan('supplier:update'), del: useCan('supplier:delete'), po: useCan('purchase_order:create'), bill: useCan('bill:create'), pay: useCan('bill:pay'), readBills: useCan('bill:read') };
  const q = useResource<Summary>('suppliers', `/purchasing/suppliers/${id}/summary`);
  const lookups = usePurchasingLookups('bills', can.readBills);
  const [editing, setEditing] = useState(false);
  const [newPo, setNewPo] = useState(false);
  const [newBill, setNewBill] = useState(false);
  const [paying, setPaying] = useState(false);
  const remove = useApiMutation<void>({
    resource: ['suppliers', 'purchasing-lookups'],
    mutationFn: () => api(`/crm/suppliers/${id}`, { method: 'DELETE' }),
    successMessage: tc('toast.deleted'),
    onSuccess: () => router.push('/app/purchases/suppliers'),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const s = d.supplier;
  const cur = lookups.data?.currency ?? s.currencyCode ?? 'USD';
  const money = (v: string, c = cur) => formatMoney(v, c);
  const addr = s.addresses[0];

  return (
    <div className="space-y-5">
      <Link href="/app/purchases/suppliers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t('title')}
      </Link>
      <PageHeader
        title={s.name}
        subtitle={s.code ?? undefined}
        actions={
          <>
            <StatusBadge status={s.status} label={t(`status.${s.status}`)} tone={s.status === 'BLOCKED' ? 'danger' : undefined} />
            {can.po ? (
              <Button variant="outline" size="sm" onClick={() => setNewPo(true)}>
                <ShoppingCart className="h-4 w-4" aria-hidden="true" /> {t('newOrder')}
              </Button>
            ) : null}
            {can.bill ? (
              <Button variant="outline" size="sm" onClick={() => setNewBill(true)}>
                <FileText className="h-4 w-4" aria-hidden="true" /> {t('newBill')}
              </Button>
            ) : null}
            {can.pay && d.balanceOwed !== null && Number(d.balanceOwed) > 0 ? (
              <Button size="sm" onClick={() => setPaying(true)}>
                <HandCoins className="h-4 w-4" aria-hidden="true" /> {t('pay')}
              </Button>
            ) : null}
            {can.update ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> {tc('actions.edit')}
              </Button>
            ) : null}
            {can.del ? (
              <Button
                variant="outline"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('deleteTitle'), body: t('deleteBody') })) remove.mutate();
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />

      {d.balanceOwed !== null ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={t('detail.balanceOwed')} value={money(d.balanceOwed)} hint={t('detail.openBills', { count: d.openBills ?? 0 })} />
          <StatCard label={t('detail.overdue')} value={money(d.overdue ?? '0')} tone={Number(d.overdue) > 0 ? 'danger' : 'default'} />
          <StatCard label={t('detail.totalBilled')} value={money(d.totalBilled ?? '0')} />
          <StatCard label={t('detail.totalPaid')} value={money(d.totalPaid ?? '0')} />
        </div>
      ) : null}

      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-base">{t('detail.contact')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-x-8 gap-y-2 p-4 pt-2 text-sm sm:grid-cols-2">
          <p className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            {s.email ? (
              <a className="text-brand-primary hover:underline" href={`mailto:${s.email}`}>
                {s.email}
              </a>
            ) : (
              '-'
            )}
          </p>
          <p className="flex items-center gap-2">
            <Phone className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            {[s.phone, s.mobile].filter(Boolean).join(' / ') || '-'}
          </p>
          <p>
            <span className="text-muted-foreground">{t('form.taxId')}: </span>
            {s.taxId ?? '-'}
          </p>
          <p>
            <span className="text-muted-foreground">{t('form.terms')}: </span>
            {s.paymentTermsDays === null ? '-' : t('days', { count: s.paymentTermsDays })}
          </p>
          {addr ? (
            <p className="sm:col-span-2">
              <span className="text-muted-foreground">{tc('fields.address')}: </span>
              {[addr.line1, addr.line2, addr.city, addr.state, addr.postalCode, addr.country].filter(Boolean).join(', ')}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Tabs defaultValue={d.bills ? 'bills' : 'orders'}>
        <TabsList className="flex-wrap">
          {d.bills ? <TabsTrigger value="bills">{t('detail.bills')}</TabsTrigger> : null}
          {d.orders ? <TabsTrigger value="orders">{t('detail.orders')}</TabsTrigger> : null}
          {d.payments ? <TabsTrigger value="payments">{t('detail.payments')}</TabsTrigger> : null}
        </TabsList>
        {d.bills ? (
          <TabsContent value="bills">
            <MiniTable
              caption={t('detail.bills')}
              head={[t('detail.number'), tc('fields.dueDate'), tc('fields.status'), tc('fields.balance')]}
              empty={t('detail.noBills')}
              rows={d.bills.map((b) => ({
                key: b.id,
                cells: [
                  <RowLink key="n" href={`/app/purchases/bills/${b.id}`}>{b.number.startsWith('DRAFT-') ? t('detail.draft') : b.number}</RowLink>,
                  formatDate(b.dueDate, locale),
                  <DocStatus key="s" kind="bill" status={b.effectiveStatus} />,
                  money(b.balanceDue, b.currencyCode),
                ],
              }))}
            />
          </TabsContent>
        ) : null}
        {d.orders ? (
          <TabsContent value="orders">
            <MiniTable
              caption={t('detail.orders')}
              head={[t('detail.number'), tc('fields.date'), tc('fields.status'), tc('fields.total')]}
              empty={t('detail.noOrders')}
              rows={d.orders.map((o) => ({ key: o.id, cells: [<RowLink key="n" href={`/app/purchases/orders/${o.id}`}>{o.number}</RowLink>, formatDate(o.orderDate, locale), <DocStatus key="s" kind="po" status={o.status} />, money(o.total, o.currencyCode)] }))}
            />
          </TabsContent>
        ) : null}
        {d.payments ? (
          <TabsContent value="payments">
            <MiniTable
              caption={t('detail.payments')}
              head={[t('detail.number'), tc('fields.date'), t('detail.method'), tc('fields.amount')]}
              empty={t('detail.noPayments')}
              rows={d.payments.map((p) => ({ key: p.id, cells: [<span key="n" className="font-semibold">{p.number}</span>, formatDate(p.paymentDate, locale), `${tp(`methods.${p.method}` as 'methods.CASH')}${p.status === 'VOID' ? ` (${tc('actions.void')})` : ''}`, money(p.amount, p.currencyCode)] }))}
            />
          </TabsContent>
        ) : null}
      </Tabs>

      <SupplierFormSheet open={editing} onOpenChange={setEditing} supplier={s} />
      <OrderFormSheet open={newPo} onOpenChange={setNewPo} initial={{ supplierId: id }} onSaved={(oid) => router.push(`/app/purchases/orders/${oid}`)} />
      <BillFormSheet open={newBill} onOpenChange={setNewBill} initial={{ supplierId: id }} onSaved={(bid) => router.push(`/app/purchases/bills/${bid}`)} />
      <PaymentSheet open={paying} onOpenChange={setPaying} supplierId={id} />
    </div>
  );
}
