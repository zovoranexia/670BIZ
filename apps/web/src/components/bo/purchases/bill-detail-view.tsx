'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Ban, CheckCircle2, HandCoins, Pencil, Trash2 } from 'lucide-react';
import { ErrorState, PageHeader, RowLink, Skeleton, StatCard, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDate, formatMoney } from '@/lib/format';
import { ApiError, api } from '@/lib/http';
import { formatQty } from '../inventory/inventory-shared';
import { BillFormSheet } from './bill-form';
import { PaymentSheet } from './payment-sheet';
import { DocStatus, ReasonSheet, type BillDetail } from './purchases-shared';

export function BillDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.purchases.bills');
  const tc = useTranslations('bo.common');
  const tp = useTranslations('bo.purchases.payment');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const can = { update: useCan('bill:update'), del: useCan('bill:delete'), pay: useCan('bill:pay') };
  const q = useResource<BillDetail>('bills', `/purchasing/bills/${id}`);
  const [editing, setEditing] = useState(false);
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState<{ kind: 'bill' | 'payment'; id: string; number: string } | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const post = useApiMutation<void>({
    resource: ['bills', 'purchase-orders', 'stock', 'products'],
    silentError: true,
    successMessage: t('posted'),
    mutationFn: () => api(`/purchasing/bills/${id}/post`, { method: 'POST', body: {} }),
  });
  const remove = useApiMutation<void>({
    resource: ['bills', 'purchase-orders'],
    silentError: true,
    successMessage: tc('toast.deleted'),
    mutationFn: () => api(`/purchasing/bills/${id}`, { method: 'DELETE' }),
    onSuccess: () => router.push('/app/purchases/bills'),
  });
  const doVoid = useApiMutation<{ kind: 'bill' | 'payment'; id: string; reason: string }>({
    resource: ['bills', 'payments', 'purchase-orders', 'stock', 'products', 'suppliers'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ kind, id: target, reason }) => api(kind === 'bill' ? `/purchasing/bills/${target}/void` : `/purchasing/payments/${target}/void`, { method: 'POST', body: { reason } }),
    onSuccess: () => setVoiding(null),
  });
  const fail = (e: unknown) => setNotice(e instanceof ApiError && e.message ? e.message : message(e));

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const b = q.data;
  if (!b) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const cur = b.currencyCode;
  const money = (v: string) => formatMoney(v, cur);
  const isDraft = b.status === 'DRAFT';
  const payable = b.status === 'OPEN' || b.status === 'PARTIALLY_PAID';
  const hasPayments = Number(b.amountPaid) > 0;
  const title = isDraft ? t('draftNumber') : b.number;

  return (
    <div className="space-y-5">
      <Link href="/app/purchases/bills" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t('title')}
      </Link>
      <PageHeader
        title={title}
        subtitle={b.supplier.name}
        actions={
          <>
            <DocStatus kind="bill" status={b.effectiveStatus} />
            {b.daysOverdue > 0 ? <span className="text-sm text-danger">{t('daysOverdue', { days: b.daysOverdue })}</span> : null}
            {isDraft && can.update ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> {tc('actions.edit')}
              </Button>
            ) : null}
            {isDraft && can.update ? (
              <Button
                size="sm"
                disabled={post.isPending}
                onClick={async () => {
                  setNotice(null);
                  if (await confirm({ title: t('postTitle'), body: t('postBody'), confirmLabel: t('post') })) post.mutate(undefined, { onError: fail });
                }}
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t('post')}
              </Button>
            ) : null}
            {payable && can.pay ? (
              <Button size="sm" onClick={() => setPaying(true)}>
                <HandCoins className="h-4 w-4" aria-hidden="true" /> {t('recordPayment')}
              </Button>
            ) : null}
            {isDraft && can.del ? (
              <Button
                variant="outline"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true })) remove.mutate(undefined, { onError: fail });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.delete')}
              </Button>
            ) : null}
            {b.status !== 'VOID' && can.del && !(isDraft) ? (
              <Button variant="outline" size="sm" className="text-danger" onClick={() => (setVoidError(null), setVoiding({ kind: 'bill', id: b.id, number: b.number }))} disabled={hasPayments} title={hasPayments ? t('voidBlocked') : undefined}>
                <Ban className="h-4 w-4" aria-hidden="true" /> {tc('actions.void')}
              </Button>
            ) : null}
            {isDraft && can.del ? (
              <Button variant="ghost" size="sm" onClick={() => (setVoidError(null), setVoiding({ kind: 'bill', id: b.id, number: title }))}>
                {tc('actions.void')}
              </Button>
            ) : null}
          </>
        }
      />
      <div aria-live="polite">
        {notice ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {notice}
          </p>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={tc('fields.total')} value={money(b.total)} hint={b.supplierInvoiceNumber ? t('supplierInvoiceRef', { number: b.supplierInvoiceNumber }) : undefined} />
        <StatCard label={t('detail.paid')} value={money(b.amountPaid)} tone={b.status === 'PAID' ? 'success' : 'default'} />
        <StatCard label={tc('fields.balance')} value={money(b.balanceDue)} tone={b.effectiveStatus === 'OVERDUE' ? 'danger' : 'default'} />
        <StatCard label={tc('fields.dueDate')} value={formatDate(b.dueDate, locale)} hint={t('detail.billedOn', { date: formatDate(b.billDate, locale) })} />
      </div>

      <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{tc('fields.supplier')}:</dt>
          <dd>
            <RowLink href={`/app/purchases/suppliers/${b.supplier.id}`}>{b.supplier.name}</RowLink>
          </dd>
        </div>
        {b.purchaseOrder ? (
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t('detail.purchaseOrder')}:</dt>
            <dd>
              <RowLink href={`/app/purchases/orders/${b.purchaseOrder.id}`}>{b.purchaseOrder.number}</RowLink>
            </dd>
          </div>
        ) : null}
        {b.journalEntry ? (
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t('detail.journalEntry')}:</dt>
            <dd className="font-mono text-xs">{b.journalEntry.entryNumber}</dd>
          </div>
        ) : null}
      </dl>

      <section>
        <h2 className="mb-2 text-sm font-semibold">{t('detail.lines')}</h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('detail.lines')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.description')}</th>
                <th scope="col" className="px-3 py-2.5 text-left">{t('detail.account')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.quantity')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{t('detail.unitCost')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.tax')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {b.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2.5">
                    {l.product ? <RowLink href={`/app/inventory/products/${l.product.id}`}>{l.description}</RowLink> : l.description}
                    {l.product?.trackInventory ? <span className="block text-xs text-muted-foreground">{b.purchaseOrderId ? t('detail.stockViaPo') : t('detail.stockReceived')}</span> : null}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-muted-foreground">
                    {l.account.code} {l.account.name}
                  </td>
                  <td className="tabular px-3 py-2.5 text-right">{formatQty(l.quantity)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.unitCost)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.lineTax)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border-strong text-sm">
              <tr>
                <th scope="row" colSpan={5} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{t('detail.subtotal')}</th>
                <td className="tabular px-3 py-1.5 text-right">{money(b.subtotal)}</td>
              </tr>
              <tr>
                <th scope="row" colSpan={5} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{tc('fields.tax')}</th>
                <td className="tabular px-3 py-1.5 text-right">{money(b.taxTotal)}</td>
              </tr>
              <tr className="font-semibold">
                <th scope="row" colSpan={5} className="px-3 py-2 text-right">{tc('fields.total')}</th>
                <td className="tabular px-3 py-2 text-right">{money(b.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {b.notes ? <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{b.notes}</p> : null}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">{t('detail.payments')}</h2>
        {b.allocations.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{t('detail.noPayments')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface text-sm">
            {b.allocations.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span>
                  <span className="font-semibold">{a.payment.number}</span>
                  <span className="block text-xs text-muted-foreground">
                    {formatDate(a.payment.paymentDate, locale)} · {tp(`methods.${a.payment.method}` as 'methods.CASH')}
                    {a.payment.reference ? ` · ${a.payment.reference}` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  {a.payment.status === 'VOID' ? <span className="text-xs font-semibold uppercase text-danger">{tc('actions.void')}</span> : null}
                  <span className={`tabular ${a.payment.status === 'VOID' ? 'text-muted-foreground line-through' : ''}`}>{money(a.amount)}</span>
                  {can.pay && a.payment.status === 'COMPLETED' ? (
                    <Button variant="ghost" size="sm" className="text-danger" onClick={() => (setVoidError(null), setVoiding({ kind: 'payment', id: a.payment.id, number: a.payment.number }))}>
                      {t('voidPayment')}
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <BillFormSheet open={editing} onOpenChange={setEditing} bill={b} />
      <PaymentSheet open={paying} onOpenChange={setPaying} supplierId={b.supplierId} billId={b.id} />
      <ReasonSheet
        open={voiding !== null}
        onOpenChange={(o) => (o ? undefined : setVoiding(null))}
        title={voiding?.kind === 'payment' ? t('voidPaymentTitle', { number: voiding.number }) : t('voidTitle', { number: voiding?.number ?? '' })}
        description={voiding?.kind === 'payment' ? t('voidPaymentBody') : t('voidBody')}
        confirmLabel={tc('actions.void')}
        busy={doVoid.isPending}
        error={voidError}
        onSubmit={(reason) => doVoid.mutate({ kind: voiding!.kind, id: voiding!.id, reason }, { onError: (e) => setVoidError(e instanceof ApiError && e.message ? e.message : message(e)) })}
      />
    </div>
  );
}
