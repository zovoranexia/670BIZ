'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { HandCoins, Plus } from 'lucide-react';
import { DataTable, PageHeader, RowLink, StatCard, StatusBadge, useApiMutation, useCan, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRouter } from '@/i18n/navigation';
import { formatDate, formatMoney } from '@/lib/format';
import { ApiError, api } from '@/lib/http';
import { BillFormSheet } from './bill-form';
import { PaymentSheet } from './payment-sheet';
import { DocStatus, ReasonSheet, usePurchasingLookups, type BillRow, type PaymentRow } from './purchases-shared';

interface Aging {
  asOf: string;
  currency: string;
  totals: { current: string; days1to30: string; days31to60: string; days61to90: string; days90plus: string; total: string };
  suppliers: { supplierId: string; name: string; current: string; days1to30: string; days31to60: string; days61to90: string; days90plus: string; total: string; bills: number }[];
}
const BILL_STATUSES = ['DRAFT', 'OPEN', 'PARTIALLY_PAID', 'OVERDUE', 'PAID', 'VOID'] as const;
const BUCKETS = ['current', 'days1to30', 'days31to60', 'days61to90', 'days90plus'] as const;

export function PayablesAging({ aging, showSuppliers }: { aging: Aging | undefined; showSuppliers?: boolean }) {
  const t = useTranslations('bo.purchases.aging');
  const cur = aging?.currency ?? 'USD';
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {BUCKETS.map((b) => (
          <StatCard key={b} label={t(`buckets.${b}`)} value={aging ? formatMoney(aging.totals[b], cur) : undefined} loading={!aging} tone={b === 'days90plus' && aging && Number(aging.totals[b]) > 0 ? 'danger' : b !== 'current' && aging && Number(aging.totals[b]) > 0 ? 'warning' : 'default'} />
        ))}
        <StatCard label={t('total')} value={aging ? formatMoney(aging.totals.total, cur) : undefined} loading={!aging} />
      </div>
      {showSuppliers && aging ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('title', { date: aging.asOf })}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left">{t('supplier')}</th>
                {BUCKETS.map((b) => (
                  <th key={b} scope="col" className="px-3 py-2.5 text-right">
                    {t(`buckets.${b}`)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2.5 text-right">{t('total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {aging.suppliers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    {t('empty')}
                  </td>
                </tr>
              ) : (
                aging.suppliers.map((s) => (
                  <tr key={s.supplierId}>
                    <td className="px-3 py-2.5">
                      <RowLink href={`/app/purchases/suppliers/${s.supplierId}`}>{s.name}</RowLink>
                    </td>
                    {BUCKETS.map((b) => (
                      <td key={b} className="tabular px-3 py-2.5 text-right">
                        {Number(s[b]) === 0 ? <span className="text-muted-foreground">-</span> : formatMoney(s[b], cur)}
                      </td>
                    ))}
                    <td className="tabular px-3 py-2.5 text-right font-semibold">{formatMoney(s.total, cur)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function PaymentsTable({ onVoid }: { onVoid: (p: PaymentRow) => void }) {
  const t = useTranslations('bo.purchases.payments');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canPay = useCan('bill:pay');
  const ls = useListState({ supplierId: '', from: '', to: '' });
  const list = useList<PaymentRow>('payments', '/purchasing/payments', ls.params);
  const lookups = usePurchasingLookups('bills');
  const ts = useTranslations('bo.purchases.payment');
  const cols: Column<PaymentRow>[] = [
    { key: 'number', header: t('columns.number'), cell: (p) => <span className="font-semibold">{p.number}</span> },
    { key: 'supplier', header: tc('fields.supplier'), cell: (p) => (p.contact ? <RowLink href={`/app/purchases/suppliers/${p.contact.id}`}>{p.contact.name}</RowLink> : '-') },
    { key: 'date', header: tc('fields.date'), hideBelow: 'sm', cell: (p) => formatDate(p.paymentDate, locale) },
    { key: 'method', header: t('columns.method'), hideBelow: 'lg', cell: (p) => ts(`methods.${p.method}` as 'methods.CASH') },
    { key: 'account', header: t('columns.account'), hideBelow: 'lg', cell: (p) => p.bankAccount?.name ?? '-' },
    { key: 'status', header: tc('fields.status'), cell: (p) => <StatusBadge status={p.status} label={t(`status.${p.status}` as 'status.COMPLETED')} /> },
    { key: 'amount', header: tc('fields.amount'), align: 'right', cell: (p) => <span className="tabular">{formatMoney(p.amount, p.currencyCode)}</span> },
    ...(canPay
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right',
            cell: (p: PaymentRow) =>
              p.status === 'COMPLETED' ? (
                <Button variant="ghost" size="sm" className="text-danger" onClick={() => onVoid(p)}>
                  {tc('actions.void')}
                </Button>
              ) : null,
          } satisfies Column<PaymentRow>,
        ]
      : []),
  ];
  return (
    <DataTable
      caption={t('title')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(p) => p.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      search={ls.search}
      onSearch={ls.setSearch}
      searchPlaceholder={t('searchPlaceholder')}
      emptyTitle={t('empty')}
      toolbar={
        <>
          <Select aria-label={tc('fields.supplier')} value={ls.filters.supplierId} onChange={(e) => ls.setFilters({ supplierId: e.target.value })} className="h-9 w-auto min-w-[9rem] py-0">
            <option value="">{t('allSuppliers')}</option>
            {(lookups.data?.suppliers ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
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

export function BillsView() {
  const t = useTranslations('bo.purchases.bills');
  const tc = useTranslations('bo.common');
  const ts = useTranslations('bo.purchases.status');
  const locale = useLocale();
  const router = useRouter();
  const canCreate = useCan('bill:create');
  const canPay = useCan('bill:pay');
  const ls = useListState({ status: '', supplierId: '', from: '', to: '' });
  const list = useList<BillRow>('bills', '/purchasing/bills', ls.params);
  const aging = useResource<Aging>('bills', '/purchasing/bills/aging');
  const lookups = usePurchasingLookups('bills');
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState<PaymentRow | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);

  const voidPayment = useApiMutation<{ id: string; reason: string }>({
    resource: ['bills', 'payments', 'suppliers'],
    silentError: true,
    mutationFn: ({ id, reason }) => api(`/purchasing/payments/${id}/void`, { method: 'POST', body: { reason } }),
    successMessage: tc('toast.saved'),
    onSuccess: () => setVoiding(null),
  });

  const cols: Column<BillRow>[] = [
    {
      key: 'number',
      header: t('columns.number'),
      sortable: true,
      cell: (b) => (
        <span>
          <RowLink href={`/app/purchases/bills/${b.id}`}>{b.number.startsWith('DRAFT-') ? t('draftNumber') : b.number}</RowLink>
          {b.supplierInvoiceNumber ? <span className="block text-xs text-muted-foreground">{b.supplierInvoiceNumber}</span> : null}
        </span>
      ),
    },
    { key: 'supplier', header: tc('fields.supplier'), cell: (b) => b.supplier.name },
    { key: 'billDate', header: t('columns.billDate'), sortable: true, hideBelow: 'lg', cell: (b) => formatDate(b.billDate, locale) },
    { key: 'dueDate', header: tc('fields.dueDate'), sortable: true, hideBelow: 'sm', cell: (b) => formatDate(b.dueDate, locale) },
    {
      key: 'status',
      header: tc('fields.status'),
      cell: (b) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <DocStatus kind="bill" status={b.effectiveStatus} />
          {b.daysOverdue > 0 ? <span className="text-xs text-danger">{t('daysOverdue', { days: b.daysOverdue })}</span> : null}
        </span>
      ),
    },
    { key: 'total', header: tc('fields.total'), sortable: true, align: 'right', hideBelow: 'md', cell: (b) => <span className="tabular">{formatMoney(b.total, b.currencyCode)}</span> },
    { key: 'balanceDue', header: tc('fields.balance'), sortable: true, align: 'right', cell: (b) => <span className="tabular font-semibold">{formatMoney(b.balanceDue, b.currencyCode)}</span> },
  ];

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            {canPay ? (
              <Button variant="outline" size="sm" onClick={() => setPaying(true)}>
                <HandCoins className="h-4 w-4" aria-hidden="true" /> {t('recordPayment')}
              </Button>
            ) : null}
            {canCreate ? (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" /> {t('new')}
              </Button>
            ) : null}
          </>
        }
      />
      <section aria-labelledby="aging-title" className="mb-5">
        <h2 id="aging-title" className="mb-2 text-sm font-semibold">
          {t('agingTitle')}
        </h2>
        <PayablesAging aging={aging.data} />
      </section>

      <Tabs defaultValue="bills">
        <TabsList>
          <TabsTrigger value="bills">{t('tabs.bills')}</TabsTrigger>
          <TabsTrigger value="payments">{t('tabs.payments')}</TabsTrigger>
          <TabsTrigger value="aging">{t('tabs.aging')}</TabsTrigger>
        </TabsList>
        <TabsContent value="bills">
          <DataTable
            caption={t('title')}
            columns={cols}
            data={list.data}
            loading={list.isLoading}
            fetching={list.isFetching}
            error={list.error}
            onRetry={() => void list.refetch()}
            rowKey={(b) => b.id}
            rowHref={(b) => `/app/purchases/bills/${b.id}`}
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
                  {BILL_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {ts(`bill.${s}`)}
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
                <Input type="date" aria-label={tc('fields.from')} value={ls.filters.from} onChange={(e) => ls.setFilters({ from: e.target.value })} className="h-9 w-auto" />
                <Input type="date" aria-label={tc('fields.to')} value={ls.filters.to} onChange={(e) => ls.setFilters({ to: e.target.value })} className="h-9 w-auto" />
              </>
            }
          />
        </TabsContent>
        <TabsContent value="payments">
          <PaymentsTable onVoid={(p) => (setVoidError(null), setVoiding(p))} />
        </TabsContent>
        <TabsContent value="aging">
          <PayablesAging aging={aging.data} showSuppliers />
        </TabsContent>
      </Tabs>

      <BillFormSheet open={creating} onOpenChange={setCreating} onSaved={(id) => router.push(`/app/purchases/bills/${id}`)} />
      <PaymentSheet open={paying} onOpenChange={setPaying} />
      <ReasonSheet
        open={voiding !== null}
        onOpenChange={(o) => (o ? undefined : setVoiding(null))}
        title={t('voidPaymentTitle', { number: voiding?.number ?? '' })}
        description={t('voidPaymentBody')}
        confirmLabel={tc('actions.void')}
        busy={voidPayment.isPending}
        error={voidError}
        onSubmit={(reason) => voidPayment.mutate({ id: voiding!.id, reason }, { onError: (e) => setVoidError(e instanceof ApiError && e.message ? e.message : tc('errors.generic')) })}
      />
    </>
  );
}
