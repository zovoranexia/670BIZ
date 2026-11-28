'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, CheckCircle2, FileText, PackageCheck, Pencil, Send, Trash2, XCircle } from 'lucide-react';
import { ErrorState, FormSheet, PageHeader, RowLink, Skeleton, StatCard, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { ApiError, api } from '@/lib/http';
import { formatQty } from '../inventory/inventory-shared';
import { parseScaled, scaledToString } from './money';
import { OrderFormSheet } from './order-form';
import { DocStatus, usePurchasingLookups, type OrderDetail } from './purchases-shared';

const AMOUNT = /^\d+(\.\d{1,4})?$/;
const today = () => new Date().toISOString().slice(0, 10);
/** Ordered minus received as an exact decimal string (floats would turn 0.3 - 0.1 into 0.19999999999999998); '' when nothing is left. */
const remaining = (q: string, r: string): string => {
  const left = (parseScaled(q) ?? 0n) - (parseScaled(r) ?? 0n);
  return left > 0n ? scaledToString(left).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '';
};

function ReceiveSheet({ order, open, onOpenChange }: { order: OrderDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.purchases.orders.receive');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const lookups = usePurchasingLookups('orders', open);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lineErr, setLineErr] = useState<Record<string, string>>({});
  const [key, setKey] = useState(() => crypto.randomUUID());
  const hasStocked = order.lines.some((l) => l.product?.trackInventory);

  useEffect(() => {
    if (!open) return;
    setQty(Object.fromEntries(order.lines.map((l) => [l.id, remaining(l.quantity, l.receivedQuantity)])));
    setWarehouseId(order.warehouseId ?? '');
    setDate(today());
    setNotes('');
    setError(null);
    setLineErr({});
    setKey(crypto.randomUUID());
  }, [open, order.id, order.receipts.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const receive = useApiMutation<void>({
    resource: ['purchase-orders', 'stock', 'products'],
    silentError: true,
    successMessage: t('done'),
    mutationFn: async () => {
      const lines = order.lines.filter((l) => qty[l.id] && Number(qty[l.id]) > 0).map((l) => ({ lineId: l.id, quantity: qty[l.id]! }));
      await api(`/purchasing/orders/${order.id}/receive`, { method: 'POST', body: { receiptKey: key, lines, ...(warehouseId ? { warehouseId } : {}), date, ...(notes.trim() ? { notes: notes.trim() } : {}) } });
    },
    onSuccess: () => onOpenChange(false),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const errs: Record<string, string> = {};
    let any = false;
    for (const l of order.lines) {
      const v = (qty[l.id] ?? '').trim();
      if (!v) continue;
      if (!AMOUNT.test(v)) errs[l.id] = tc('errors.invalidAmount');
      else if (Number(v) > 0) any = true;
    }
    setLineErr(errs);
    if (Object.keys(errs).length) return;
    if (!any) return setError(t('nothing'));
    receive.mutate(undefined, { onError: (er) => setError(er instanceof ApiError && er.message ? er.message : message(er)) });
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t('title', { number: order.number })}
      description={t('description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="receive-form" disabled={receive.isPending}>
            {t('confirm')}
          </Button>
        </>
      }
    >
      <form id="receive-form" onSubmit={submit} noValidate className="space-y-4">
        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {hasStocked ? (
            <div>
              <Label htmlFor="rc-wh">{t('warehouse')}</Label>
              <Select id="rc-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">{t('defaultWarehouse')}</option>
                {(lookups.data?.warehouses ?? []).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div>
            <Label htmlFor="rc-date">{t('date')}</Label>
            <Input id="rc-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[30rem] text-sm">
            <caption className="sr-only">{t('title', { number: order.number })}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left">{tc('fields.description')}</th>
                <th scope="col" className="px-3 py-2 text-right">{t('ordered')}</th>
                <th scope="col" className="px-3 py-2 text-right">{t('alreadyReceived')}</th>
                <th scope="col" className="px-3 py-2 text-right">{t('receiveNow')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {order.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2">
                    {l.description}
                    {l.product?.trackInventory ? <span className="block text-xs text-muted-foreground">{t('stocked')}</span> : null}
                  </td>
                  <td className="tabular px-3 py-2 text-right">{formatQty(l.quantity)}</td>
                  <td className="tabular px-3 py-2 text-right">{formatQty(l.receivedQuantity)}</td>
                  <td className="px-3 py-2 text-right">
                    <Input
                      aria-label={`${t('receiveNow')}: ${l.description}`}
                      inputMode="decimal"
                      value={qty[l.id] ?? ''}
                      onChange={(e) => setQty((cur) => ({ ...cur, [l.id]: e.target.value }))}
                      className="tabular ml-auto h-9 w-24 text-right"
                      aria-invalid={!!lineErr[l.id]}
                    />
                    {lineErr[l.id] ? (
                      <p role="alert" className="mt-1 text-xs text-danger">
                        {lineErr[l.id]}
                      </p>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <Label htmlFor="rc-notes">{tc('fields.notes')}</Label>
          <Textarea id="rc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={300} />
        </div>
        <p className="text-xs text-muted-foreground">{t('ledgerNote')}</p>
      </form>
    </FormSheet>
  );
}

function SendSheet({ order, open, onOpenChange }: { order: OrderDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.purchases.orders.send');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [email, setEmail] = useState(true);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hasEmail = !!order.supplier.email;
  useEffect(() => {
    if (open) {
      setEmail(hasEmail);
      setText('');
      setError(null);
    }
  }, [open, hasEmail]);
  const send = useApiMutation<void, OrderDetail>({
    resource: 'purchase-orders',
    silentError: true,
    successMessage: (r) => (r.emailQueued ? t('sentEmailed') : t('sent')),
    mutationFn: () => api<OrderDetail>(`/purchasing/orders/${order.id}/send`, { method: 'POST', body: { email: email && hasEmail, ...(text.trim() ? { message: text.trim() } : {}) } }),
    onSuccess: () => onOpenChange(false),
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('title', { number: order.number })}
      description={t('description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="send-form" disabled={send.isPending}>
            {tc('actions.send')}
          </Button>
        </>
      }
    >
      <form
        id="send-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          send.mutate(undefined, { onError: (er) => setError(message(er)) });
        }}
      >
        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={email && hasEmail} disabled={!hasEmail} onChange={(e) => setEmail(e.target.checked)} />
          <span>
            {t('emailSupplier')}
            <span className="block text-xs text-muted-foreground">{hasEmail ? order.supplier.email : t('noEmail')}</span>
          </span>
        </label>
        {email && hasEmail ? (
          <div>
            <Label htmlFor="send-msg">{t('message')}</Label>
            <Textarea id="send-msg" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={1000} />
          </div>
        ) : null}
      </form>
    </FormSheet>
  );
}

export function OrderDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.purchases.orders');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const can = { update: useCan('purchase_order:update'), approve: useCan('purchase_order:approve'), receive: useCan('purchase_order:receive'), del: useCan('purchase_order:delete'), bill: useCan('bill:create') };
  const q = useResource<OrderDetail>('purchase-orders', `/purchasing/orders/${id}`);
  const [editing, setEditing] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const message = useErrorMessage();

  const act = useApiMutation<{ path: string; body?: unknown; method?: 'POST' | 'DELETE'; after?: () => void }>({
    resource: ['purchase-orders', 'bills'],
    silentError: true,
    mutationFn: ({ path, body, method }) => api(`/purchasing/orders/${id}${path}`, { method: method ?? 'POST', body: body ?? (method === 'DELETE' ? undefined : {}) }),
    successMessage: tc('toast.saved'),
    onSuccess: (_r, v) => v.after?.(),
  });
  const run = (v: { path: string; body?: unknown; method?: 'POST' | 'DELETE'; after?: () => void }) => {
    setNotice(null);
    act.mutate(v, { onError: (e) => setNotice(e instanceof ApiError && e.message ? e.message : message(e)) });
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const o = q.data;
  if (!o) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const cur = o.currencyCode;
  const money = (v: string) => formatMoney(v, cur);
  const receivable = ['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'].includes(o.status);
  const billable = ['APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(o.status);
  const ordered = o.lines.reduce((s, l) => s + Number(l.quantity), 0);
  const received = o.lines.reduce((s, l) => s + Number(l.receivedQuantity), 0);
  const pctReceived = ordered > 0 ? Math.min(100, Math.round((received / ordered) * 100)) : 0;
  const canCancel = ['DRAFT', 'APPROVED', 'SENT'].includes(o.status) && received === 0;

  return (
    <div className="space-y-5">
      <Link href="/app/purchases/orders" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t('title')}
      </Link>
      <PageHeader
        title={o.number}
        subtitle={o.supplier.name}
        actions={
          <>
            <DocStatus kind="po" status={o.status} />
            {o.status === 'DRAFT' && can.update ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> {tc('actions.edit')}
              </Button>
            ) : null}
            {o.status === 'DRAFT' && can.approve ? (
              <Button variant="outline" size="sm" onClick={() => run({ path: '/approve' })} disabled={act.isPending}>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.approve')}
              </Button>
            ) : null}
            {['DRAFT', 'APPROVED', 'SENT'].includes(o.status) && can.approve ? (
              <Button variant={o.status === 'DRAFT' ? 'outline' : 'primary'} size="sm" onClick={() => setSending(true)}>
                <Send className="h-4 w-4" aria-hidden="true" /> {o.status === 'SENT' ? t('resend') : tc('actions.send')}
              </Button>
            ) : null}
            {receivable && can.receive ? (
              <Button size="sm" onClick={() => setReceiving(true)}>
                <PackageCheck className="h-4 w-4" aria-hidden="true" /> {t('receiveGoods')}
              </Button>
            ) : null}
            {billable && can.bill ? (
              <Button
                variant="outline"
                size="sm"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate(
                    { path: '/convert-to-bill' },
                    { onSuccess: (b) => router.push(`/app/purchases/bills/${(b as { id: string }).id}`), onError: (e) => setNotice(e instanceof ApiError && e.message ? e.message : message(e)) },
                  )
                }
              >
                <FileText className="h-4 w-4" aria-hidden="true" /> {t('convertToBill')}
              </Button>
            ) : null}
            {['PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED'].includes(o.status) && can.update ? (
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  if (await confirm({ title: t('closeTitle'), body: t('closeBody'), confirmLabel: t('close') })) run({ path: '/close' });
                }}
              >
                {t('close')}
              </Button>
            ) : null}
            {canCancel && can.update ? (
              <Button
                variant="outline"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('cancelTitle'), body: t('cancelBody'), confirmLabel: t('cancelOrder') })) run({ path: '/cancel' });
                }}
              >
                <XCircle className="h-4 w-4" aria-hidden="true" /> {t('cancelOrder')}
              </Button>
            ) : null}
            {o.status === 'DRAFT' && can.del ? (
              <Button
                variant="outline"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true })) run({ path: '', method: 'DELETE', after: () => router.push('/app/purchases/orders') });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.delete')}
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
        <StatCard label={tc('fields.total')} value={money(o.total)} hint={t('lineCount', { count: o.lines.length })} />
        <StatCard label={t('detail.received')} value={`${pctReceived}%`} hint={t('detail.receivedOf', { received: formatQty(String(received)), ordered: formatQty(String(ordered)) })} tone={pctReceived === 100 ? 'success' : 'default'} />
        <StatCard label={t('columns.orderDate')} value={formatDate(o.orderDate, locale)} />
        <StatCard label={t('columns.expected')} value={o.expectedDate ? formatDate(o.expectedDate, locale) : '-'} hint={o.warehouse ? o.warehouse.name : undefined} />
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold">{t('detail.lines')}</h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('detail.lines')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.description')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{t('detail.ordered')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{t('detail.received')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{t('detail.unitCost')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.tax')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {o.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2.5">
                    {l.product ? <RowLink href={`/app/inventory/products/${l.product.id}`}>{l.description}</RowLink> : l.description}
                    {l.product ? <span className="block font-mono text-xs text-muted-foreground">{l.product.sku}</span> : null}
                  </td>
                  <td className="tabular px-3 py-2.5 text-right">{formatQty(l.quantity)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{formatQty(l.receivedQuantity)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.unitCost)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.lineTax)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{money(l.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border-strong text-sm">
              <tr>
                <th scope="row" colSpan={5} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{t('detail.subtotal')}</th>
                <td className="tabular px-3 py-1.5 text-right">{money(o.subtotal)}</td>
              </tr>
              <tr>
                <th scope="row" colSpan={5} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{tc('fields.tax')}</th>
                <td className="tabular px-3 py-1.5 text-right">{money(o.taxTotal)}</td>
              </tr>
              <tr className="font-semibold">
                <th scope="row" colSpan={5} className="px-3 py-2 text-right">{tc('fields.total')}</th>
                <td className="tabular px-3 py-2 text-right">{money(o.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {o.notes ? <p className="mt-2 text-sm text-muted-foreground">{o.notes}</p> : null}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t('detail.receipts')}</h2>
          {o.receipts.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{t('detail.noReceipts')}</p>
          ) : (
            <ol className="space-y-2">
              {o.receipts.map((r) => (
                <li key={r.receiptKey} className="rounded-xl border border-border bg-surface p-3 text-sm">
                  <p className="font-semibold">{formatDateTime(r.at, locale)}</p>
                  <ul className="mt-1 text-xs text-muted-foreground">
                    {r.lines.map((l) => (
                      <li key={l.lineId}>
                        {formatQty(l.quantity)} × {l.description} {l.stocked ? `(${money(l.unitCost)})` : ''}
                      </li>
                    ))}
                  </ul>
                  {r.notes ? <p className="mt-1 text-xs">{r.notes}</p> : null}
                </li>
              ))}
            </ol>
          )}
        </section>
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t('detail.bills')}</h2>
          {o.bills.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{t('detail.noBills')}</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border bg-surface text-sm">
              {o.bills.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <span>
                    <RowLink href={`/app/purchases/bills/${b.id}`}>{b.number}</RowLink>
                    <span className="block text-xs text-muted-foreground">{formatDate(b.billDate, locale)}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <DocStatus kind="bill" status={b.status} />
                    <span className="tabular">{money(b.total)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <OrderFormSheet open={editing} onOpenChange={setEditing} order={o} />
      <ReceiveSheet order={o} open={receiving} onOpenChange={setReceiving} />
      <SendSheet order={o} open={sending} onOpenChange={setSending} />
    </div>
  );
}
