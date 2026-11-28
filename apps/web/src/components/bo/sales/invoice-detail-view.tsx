'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Copy, CreditCard, Download, FilePlus2, Pencil, Send, Ban, CopyPlus, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, useToast } from '@/components/bo';
import { linesFromDoc, linesToPayload } from './line-items';
import { isPositiveStr, sumStrings, scaledToString, scaledOrZero } from './money';
import { copyText, ReasonSheet, RecordPaymentSheet } from './sales-dialogs';
import { RefundPaymentSheet, type RefundablePayment } from './payments-view';
import { downloadAuthenticated, isOverdue, isPayable, SALES_RESOURCES, SalesStatus, useFmt, type DocLine } from './sales-shared';

interface Allocation {
  id: string;
  amount: string;
  payment: { id: string; number: string; method: string; paymentDate: string; status: string };
}
interface CreditAllocation {
  id: string;
  amount: string;
  appliedAt: string;
  creditNote: { id: string; number: string };
}
interface InvoiceDetail {
  id: string;
  number: string;
  status: string;
  source: string;
  contactId: string;
  contact: { id: string; name: string; email: string | null };
  issueDate: string;
  dueDate: string;
  currencyCode: string;
  reference: string | null;
  notes: string | null;
  terms: string | null;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  shippingAmount: string;
  total: string;
  amountPaid: string;
  amountCredited: string;
  balanceDue: string;
  voidReason: string | null;
  sentAt: string | null;
  paidAt: string | null;
  payUrl: string | null;
  payLink: { viewCount: number; lastViewedAt: string | null } | null;
  lines: DocLine[];
  allocations: Allocation[];
  creditAllocations: CreditAllocation[];
}
interface Activity {
  events: { id: string; kind: 'audit' | 'access'; action: string; actor: string | null; at: string }[];
  remindersSent: number;
  lastReminderAt: string | null;
  firstViewedAt: string | null;
}

export function InvoiceDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const can = { update: useCan('invoice:update'), send: useCan('invoice:send'), void: useCan('invoice:void'), create: useCan('invoice:create'), pay: useCan('payment:create'), refund: useCan('payment:refund'), credit: useCan('credit_note:create') };
  const inv = useResource<InvoiceDetail>('invoices', `/invoices/${id}`);
  const activity = useResource<Activity>('invoices', `/invoices/${id}/activity`, ['activity']);
  const [payOpen, setPayOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [refund, setRefund] = useState<RefundablePayment | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);

  const run = useApiMutation<{ path: string; body?: unknown; toast: string }, unknown>({
    resource: SALES_RESOURCES,
    mutationFn: (v) => api(v.path, { method: 'POST', body: v.body }),
    successMessage: (_r, v) => v.toast,
  });
  const doVoid = useApiMutation<string>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: (reason) => api(`/invoices/${id}/void`, { method: 'POST', body: { reason } }),
    successMessage: t('invoices.toast.voided'),
    onSuccess: () => setVoidOpen(false),
  });
  const duplicate = useApiMutation<InvoiceDetail, { id: string }>({
    resource: SALES_RESOURCES,
    mutationFn: (d) =>
      api<{ id: string }>('/invoices', {
        method: 'POST',
        body: { contactId: d.contactId, reference: d.reference || undefined, notes: d.notes || undefined, terms: d.terms || undefined, shippingAmount: d.shippingAmount, lines: linesToPayload(linesFromDoc(d.lines)) },
      }),
    successMessage: t('invoices.toast.duplicated'),
    onSuccess: (r) => router.push(`/app/sales/invoices/${r.id}`),
  });

  const taxes = useMemo(() => {
    const map = new Map<string, { percent: string; net: string[]; tax: string[] }>();
    for (const l of inv.data?.lines ?? []) {
      if (!isPositiveStr(l.lineTax ?? '0')) continue;
      const row = map.get(l.taxPercent) ?? { percent: l.taxPercent, net: [], tax: [] };
      row.net.push(scaledToString(scaledOrZero(l.lineSubtotal ?? '0') - scaledOrZero(l.lineDiscount ?? '0')));
      row.tax.push(l.lineTax ?? '0');
      map.set(l.taxPercent, row);
    }
    return [...map.values()].map((r) => ({ percent: r.percent, net: sumStrings(r.net), tax: sumStrings(r.tax) }));
  }, [inv.data]);

  if (inv.isError) return <ErrorState error={inv.error} onRetry={() => void inv.refetch()} />;
  if (!inv.data) {
    return (
      <div aria-busy="true" className="space-y-4">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  const d = inv.data;
  const overdue = isOverdue(d);
  const isDraft = d.status === 'DRAFT';
  const payable = isPayable(d.status);
  const cur = d.currencyCode;
  const hasMoney = isPositiveStr(d.amountPaid) || isPositiveStr(d.amountCredited);

  const download = async () => {
    setBusyPdf(true);
    try {
      await downloadAuthenticated(`/invoices/${id}/pdf`, `${d.number}.pdf`);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusyPdf(false);
    }
  };
  const copyLink = async () => {
    if (!d.payUrl) return;
    if (await copyText(d.payUrl)) toast.success(t('invoices.toast.linkCopied'));
    else toast.error(t('invoices.copyFailed'));
  };
  const askSend = async () => {
    if (await confirm({ title: isDraft ? t('invoices.confirm.issueSendTitle') : t('invoices.confirm.resendTitle'), body: d.contact.email ? t('invoices.confirm.sendBody', { email: d.contact.email }) : t('invoices.confirm.noEmail'), confirmLabel: t('invoices.actions.send') }))
      run.mutate({ path: `/invoices/${id}/send`, toast: isDraft ? t('invoices.toast.issued') : tc('toast.sent') });
  };
  const askIssue = async () => {
    if (await confirm({ title: t('invoices.confirm.issueTitle'), body: t('invoices.confirm.issueBody'), confirmLabel: t('invoices.actions.markSent') })) run.mutate({ path: `/invoices/${id}/issue`, toast: t('invoices.toast.issued') });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={isDraft ? t('invoices.draftTitle') : d.number}
        subtitle={d.contact.name}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/app/sales/invoices">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {tc('actions.back')}
              </Link>
            </Button>
            {isDraft && can.update ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/app/sales/invoices/${id}/edit`}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.edit')}
                </Link>
              </Button>
            ) : null}
            {isDraft && can.send ? (
              <>
                <Button size="sm" onClick={() => void askSend()} disabled={run.isPending}>
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {t('invoices.actions.issueSend')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void askIssue()} disabled={run.isPending}>
                  <CheckCheck className="h-4 w-4" aria-hidden="true" />
                  {t('invoices.actions.markSent')}
                </Button>
              </>
            ) : null}
            {!isDraft && d.status !== 'VOID' && can.send ? (
              <Button size="sm" variant="outline" onClick={() => void askSend()} disabled={run.isPending}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {t('invoices.actions.resend')}
              </Button>
            ) : null}
            {payable && can.pay ? (
              <Button size="sm" onClick={() => setPayOpen(true)}>
                <CreditCard className="h-4 w-4" aria-hidden="true" />
                {t('invoices.actions.recordPayment')}
              </Button>
            ) : null}
            {d.payUrl && payable ? (
              <Button size="sm" variant="outline" onClick={() => void copyLink()}>
                <Copy className="h-4 w-4" aria-hidden="true" />
                {t('invoices.actions.copyPayLink')}
              </Button>
            ) : null}
            {!isDraft ? (
              <Button size="sm" variant="outline" onClick={() => void download()} disabled={busyPdf}>
                <Download className="h-4 w-4" aria-hidden="true" />
                {t('invoices.actions.downloadPdf')}
              </Button>
            ) : null}
            {can.create ? (
              <Button size="sm" variant="outline" onClick={() => duplicate.mutate(d)} disabled={duplicate.isPending}>
                <CopyPlus className="h-4 w-4" aria-hidden="true" />
                {t('invoices.actions.duplicate')}
              </Button>
            ) : null}
            {(payable || d.status === 'PAID') && can.credit ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/app/sales/credit-notes/new?invoiceId=${id}`}>
                  <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                  {t('invoices.actions.createCredit')}
                </Link>
              </Button>
            ) : null}
            {d.status !== 'VOID' && can.void && !hasMoney ? (
              <Button size="sm" variant="danger" onClick={() => setVoidOpen(true)}>
                <Ban className="h-4 w-4" aria-hidden="true" />
                {tc('actions.void')}
              </Button>
            ) : null}
          </div>
        }
      />

      {d.status === 'VOID' ? (
        <p role="status" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
          {t('invoices.voidedBanner', { reason: d.voidReason ?? '' })}
        </p>
      ) : null}
      {overdue && d.status !== 'VOID' ? (
        <p role="status" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
          {t('invoices.overdueBanner', { date: fmt.date(d.dueDate) })}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('detail.summary')}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
              <Fact label={tc('fields.status')}>
                <SalesStatus status={d.status} overdue={overdue} />
              </Fact>
              <Fact label={tc('fields.customer')}>
                <Link href={`/app/crm/contacts/${d.contact.id}`} className="font-medium text-brand-primary hover:underline">
                  {d.contact.name}
                </Link>
              </Fact>
              <Fact label={t('form.issueDate')}>{fmt.date(d.issueDate)}</Fact>
              <Fact label={tc('fields.dueDate')}>
                <span className={cn(overdue && 'font-semibold text-danger')}>{fmt.date(d.dueDate)}</span>
              </Fact>
              <Fact label={tc('fields.reference')}>{d.reference || '-'}</Fact>
              <Fact label={t('detail.source')}>{t(`source.${d.source}` as 'source.MANUAL')}</Fact>
              {d.sentAt ? <Fact label={t('detail.sentAt')}>{fmt.dateTime(d.sentAt)}</Fact> : null}
              {d.payLink ? <Fact label={t('detail.linkViews')}>{d.payLink.viewCount}</Fact> : null}
              {d.paidAt ? <Fact label={t('detail.paidAt')}>{fmt.dateTime(d.paidAt)}</Fact> : null}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('detail.balanceCard')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm" aria-live="polite">
            <Row label={tc('fields.total')} value={fmt.money(d.total, cur)} />
            <Row label={t('detail.paid')} value={fmt.money(d.amountPaid, cur)} />
            <Row label={t('detail.credited')} value={fmt.money(d.amountCredited, cur)} />
            <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
              <span>{t('detail.balanceDue')}</span>
              <span className={cn('tabular', overdue && 'text-danger')}>{fmt.money(d.balanceDue, cur)}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('form.lines')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-sm">
              <caption className="sr-only">{t('form.lines')}</caption>
              <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 text-left font-semibold">
                    {tc('fields.description')}
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    {tc('fields.quantity')}
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    {tc('fields.price')}
                  </th>
                  <th scope="col" className="hidden py-2 text-right font-semibold sm:table-cell">
                    {t('form.discountPercent')}
                  </th>
                  <th scope="col" className="hidden py-2 text-right font-semibold sm:table-cell">
                    {tc('fields.tax')}
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    {tc('fields.total')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {d.lines.map((l) => (
                  <tr key={l.id ?? l.position}>
                    <td className="py-2 pr-3">{l.description}</td>
                    <td className="tabular py-2 text-right">
                      {Number(l.quantity)} {l.unit ?? ''}
                    </td>
                    <td className="tabular py-2 text-right">{fmt.money(l.unitPrice, cur)}</td>
                    <td className="tabular hidden py-2 text-right sm:table-cell">{Number(l.discountPercent)}%</td>
                    <td className="tabular hidden py-2 text-right sm:table-cell">{Number(l.taxPercent)}%</td>
                    <td className="tabular py-2 text-right font-medium">{fmt.money(l.lineTotal, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ml-auto mt-4 w-full max-w-sm space-y-1.5 text-sm">
            <Row label={t('form.subtotal')} value={fmt.money(d.subtotal, cur)} />
            {isPositiveStr(d.discountTotal) ? <Row label={tc('fields.discount')} value={`-${fmt.money(d.discountTotal, cur)}`} /> : null}
            {taxes.map((x) => (
              <Row key={x.percent} label={t('detail.taxOn', { percent: Number(x.percent), net: fmt.money(x.net, cur) })} value={fmt.money(x.tax, cur)} />
            ))}
            {isPositiveStr(d.shippingAmount) ? <Row label={t('form.shipping')} value={fmt.money(d.shippingAmount, cur)} /> : null}
            <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
              <span>{tc('fields.total')}</span>
              <span className="tabular">{fmt.money(d.total, cur)}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('detail.payments')}</CardTitle>
          </CardHeader>
          <CardContent>
            {d.allocations.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('detail.noPayments')}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.allocations.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <p className="font-medium">{a.payment.number}</p>
                      <p className="text-xs text-muted-foreground">
                        {t(`method.${a.payment.method}` as 'method.CASH')} - {fmt.date(a.payment.paymentDate)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <SalesStatus status={a.payment.status} />
                      <span className="tabular font-semibold">{fmt.money(a.amount, cur)}</span>
                      {can.refund && (a.payment.status === 'COMPLETED' || a.payment.status === 'PARTIALLY_REFUNDED') ? (
                        <Button size="sm" variant="outline" onClick={() => setRefund({ id: a.payment.id, number: a.payment.number, amount: a.amount, currencyCode: cur })}>
                          {t('payments.refund.action')}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('detail.creditsApplied')}</CardTitle>
          </CardHeader>
          <CardContent>
            {d.creditAllocations.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('detail.noCredits')}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.creditAllocations.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                    <div>
                      <Link href={`/app/sales/credit-notes/${c.creditNote.id}`} className="font-medium text-brand-primary hover:underline">
                        {c.creditNote.number}
                      </Link>
                      <p className="text-xs text-muted-foreground">{fmt.date(c.appliedAt)}</p>
                    </div>
                    <span className="tabular font-semibold">{fmt.money(c.amount, cur)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {d.notes || d.terms ? (
        <Card>
          <CardContent className="grid gap-4 pt-5 text-sm md:grid-cols-2">
            {d.notes ? (
              <div>
                <h3 className="mb-1 font-semibold">{tc('fields.notes')}</h3>
                <p className="whitespace-pre-wrap text-muted-foreground">{d.notes}</p>
              </div>
            ) : null}
            {d.terms ? (
              <div>
                <h3 className="mb-1 font-semibold">{t('form.terms')}</h3>
                <p className="whitespace-pre-wrap text-muted-foreground">{d.terms}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('detail.activity')}</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : activity.isError ? (
            <p className="text-sm text-muted-foreground">{t('detail.activityUnavailable')}</p>
          ) : (
            <>
              {activity.data && (activity.data.remindersSent > 0 || activity.data.firstViewedAt) ? (
                <p className="mb-3 text-sm text-muted-foreground">
                  {activity.data.firstViewedAt ? t('detail.firstViewed', { date: fmt.dateTime(activity.data.firstViewedAt) }) : ''} {activity.data.remindersSent > 0 ? t('detail.reminders', { count: activity.data.remindersSent }) : ''}
                </p>
              ) : null}
              {(activity.data?.events.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">{t('detail.noActivity')}</p>
              ) : (
                <ol className="space-y-2 text-sm">
                  {activity.data!.events.map((e) => (
                    <li key={e.id} className="flex flex-wrap justify-between gap-2 border-b border-border pb-2 last:border-0">
                      <span>
                        {t.has(`activity.${e.action.replace(/\./g, '_')}` as 'activity.invoice_create') ? t(`activity.${e.action.replace(/\./g, '_')}` as 'activity.invoice_create') : e.action}
                        {e.actor ? <span className="text-muted-foreground"> - {e.actor}</span> : null}
                      </span>
                      <time dateTime={e.at} className="text-xs text-muted-foreground">
                        {fmt.dateTime(e.at)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <RecordPaymentSheet open={payOpen} onOpenChange={setPayOpen} invoice={{ id: d.id, number: d.number, balanceDue: d.balanceDue, currencyCode: cur }} />
      <ReasonSheet open={voidOpen} onOpenChange={setVoidOpen} title={t('void.title', { number: d.number })} description={t('void.desc')} label={t('void.reason')} submitLabel={t('void.submit')} onSubmit={(r) => doVoid.mutate(r)} pending={doVoid.isPending} error={doVoid.error} />
      <RefundPaymentSheet payment={refund} onClose={() => setRefund(null)} />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular">{value}</span>
    </div>
  );
}
