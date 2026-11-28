'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, KeyRound, PackageCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useResource } from '@/components/bo';
import { Detail, PlatformError, Section } from './platform-ui';
import { ORDER_TONE, type OrderDetail } from './orders-shared';

type Action = 'issue-license' | 'provision';
interface Outcome {
  status: 'provisioned' | 'already_provisioned' | 'skipped';
}

export function OrderDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.platform.orders');
  const ts = useTranslations('bo.platform.shared');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canIssue = useCan('license:create');
  const canProvision = useCan('license_order:update');
  const q = useResource<OrderDetail>('platform', `/licensing/orders/${id}`);
  const [action, setAction] = useState<Action | null>(null);
  const [force, setForce] = useState(false);
  const [reason, setReason] = useState('');
  const o = q.data;

  const run = useApiMutation<{ action: Action; force: boolean; reason: string }, Outcome>({
    resource: 'platform',
    mutationFn: ({ action: a, force: f, reason: r }) => api<Outcome>(`/licensing/orders/${id}/${a}`, { method: 'POST', body: { ...(f ? { force: true } : {}), ...(r.trim() ? { reason: r.trim() } : {}) } }),
    successMessage: (res) => t(`result.${res.status}` as 'result.provisioned'),
    onSuccess: () => close(),
  });

  function close() {
    setAction(null);
    setForce(false);
    setReason('');
  }

  if (q.error && !o) return <><PageHeader title={t('detail.title')} /><PlatformError error={q.error} onRetry={() => void q.refetch()} /></>;
  if (!o) return <div className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-64 w-full" /></div>;

  const invoicePaid = o.invoice?.status === 'PAID';
  const isLicenseOrder = o.model === 'PERPETUAL_LICENSE' || o.kind !== 'NEW';
  const open = o.status !== 'CANCELLED' && o.status !== 'REFUNDED';
  const meta = o.checkout ?? {};
  const metaRows: [string, string | number | undefined][] = [
    [t('detail.checkout.company'), meta.company],
    [t('detail.checkout.contactName'), meta.contactName],
    [t('detail.checkout.phone'), meta.phone],
    [t('detail.checkout.country'), meta.country],
    [t('detail.checkout.taxId'), meta.taxId],
    [t('detail.checkout.domain'), meta.domain],
    [t('detail.checkout.paymentMethod'), meta.paymentMethod],
    [t('detail.checkout.users'), meta.userCount],
    [t('detail.checkout.notes'), meta.notes],
  ];
  const timeline: { label: string; at: string | null }[] = [
    { label: t('detail.timeline.created'), at: o.createdAt },
    { label: t('detail.timeline.paid'), at: o.paidAt },
    { label: t('detail.timeline.provisioned'), at: o.provisionedAt },
  ];

  return (
    <div className="space-y-4">
      <Link href="/app/platform/orders" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t('detail.back')}
      </Link>
      <PageHeader
        title={t('detail.heading', { number: o.number })}
        subtitle={`${o.contact.name} - ${o.plan.name}`}
        actions={
          <>
            <StatusBadge status={o.status} tone={ORDER_TONE[o.status]} label={t(`status.${o.status}` as 'status.PAID')} />
            {open && !o.provisionedAt && isLicenseOrder && canIssue ? (
              <Button size="sm" onClick={() => setAction('issue-license')}><KeyRound className="h-4 w-4" aria-hidden="true" />{t('actions.issueLicense')}</Button>
            ) : null}
            {open && !o.provisionedAt && canProvision ? (
              <Button size="sm" variant="outline" onClick={() => setAction('provision')}><PackageCheck className="h-4 w-4" aria-hidden="true" />{t('actions.provision')}</Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Section title={t('detail.lines')}>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[30rem] text-sm">
                <caption className="sr-only">{t('detail.linesCaption')}</caption>
                <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2">{t('detail.description')}</th>
                    <th scope="col" className="px-3 py-2 text-right">{t('detail.qty')}</th>
                    <th scope="col" className="px-3 py-2 text-right">{t('detail.unit')}</th>
                    <th scope="col" className="px-3 py-2 text-right">{t('detail.lineTotal')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {o.items.map((i) => (
                    <tr key={i.id}>
                      <td className="px-3 py-2">{i.description}</td>
                      <td className="tabular px-3 py-2 text-right">{Number(i.quantity)}</td>
                      <td className="tabular px-3 py-2 text-right">{formatMoney(i.unitAmount, o.currencyCode)}</td>
                      <td className="tabular px-3 py-2 text-right font-medium">{formatMoney(i.total, o.currencyCode)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="text-sm">
                  <tr className="border-t border-border"><th scope="row" colSpan={3} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{t('detail.subtotal')}</th><td className="tabular px-3 py-1.5 text-right">{formatMoney(o.subtotal, o.currencyCode)}</td></tr>
                  {Number(o.discountTotal) ? <tr><th scope="row" colSpan={3} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{t('detail.discount')}{o.promoCode ? ` (${o.promoCode})` : ''}</th><td className="tabular px-3 py-1.5 text-right">-{formatMoney(o.discountTotal, o.currencyCode)}</td></tr> : null}
                  {Number(o.taxTotal) ? <tr><th scope="row" colSpan={3} className="px-3 py-1.5 text-right font-normal text-muted-foreground">{t('detail.tax')}</th><td className="tabular px-3 py-1.5 text-right">{formatMoney(o.taxTotal, o.currencyCode)}</td></tr> : null}
                  <tr className="border-t border-border font-bold"><th scope="row" colSpan={3} className="px-3 py-2 text-right">{t('detail.total')}</th><td className="tabular px-3 py-2 text-right">{formatMoney(o.total, o.currencyCode)}</td></tr>
                </tfoot>
              </table>
            </div>
          </Section>

          <Section title={t('detail.deliverables')}>
            <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <Detail label={t('detail.licenses')} className="sm:col-span-2">
                {o.issuedLicenses.length ? (
                  <ul className="space-y-1">
                    {o.issuedLicenses.map((l) => (
                      <li key={l.id} className="flex flex-wrap items-center gap-2">
                        <Link href={`/app/platform/licenses/${l.id}`} className="font-mono text-xs font-semibold text-brand-primary hover:underline">{l.key}</Link>
                        <Badge>{t(`licenseStatus.${l.status}` as 'licenseStatus.ACTIVE')}</Badge>
                        <span className="text-xs text-muted-foreground">{t('detail.updatesUntil', { date: formatDate(l.updatesUntil, locale) })}</span>
                      </li>
                    ))}
                  </ul>
                ) : <span className="text-muted-foreground">{t('detail.noLicense')}</span>}
              </Detail>
              <Detail label={t('detail.hosting')}>
                {o.hosting.length ? (
                  <ul className="space-y-1">
                    {o.hosting.map((h) => (
                      <li key={h.id} className="flex flex-wrap items-center gap-2">
                        <Link href={`/app/platform/hosting/${h.id}`} className="font-semibold text-brand-primary hover:underline">{h.number}</Link>
                        <Badge>{ts(`hostingStatus.${h.status}` as 'hostingStatus.ACTIVE')}</Badge>
                      </li>
                    ))}
                  </ul>
                ) : <span className="text-muted-foreground">{t('detail.noHosting')}</span>}
              </Detail>
              <Detail label={t('detail.project')}>
                {o.project ? <Link href={`/app/work/projects/${o.project.id}`} className="font-semibold text-brand-primary hover:underline">{o.project.code} - {o.project.name}</Link> : <span className="text-muted-foreground">-</span>}
              </Detail>
            </dl>
          </Section>

          {metaRows.some(([, v]) => v !== undefined && v !== '') ? (
            <Section title={t('detail.checkout.title')}>
              <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                {metaRows.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => <Detail key={k} label={k}>{String(v)}</Detail>)}
              </dl>
            </Section>
          ) : null}
        </div>

        <div className="space-y-4">
          <Section title={t('detail.customer')}>
            <dl className="space-y-2">
              <Detail label={ts('customer')}><Link href={`/app/crm/contacts/${o.contact.id}`} className="font-semibold text-brand-primary hover:underline">{o.contact.name}</Link></Detail>
              <Detail label={ts('email')}>{o.contact.email}</Detail>
              <Detail label={t('detail.plan')}>{o.plan.name} ({ts(`model.${o.model}` as 'model.MANAGED_HYBRID')})</Detail>
              <Detail label={t('detail.kind')}>{t(`kind.${o.kind}` as 'kind.NEW')}</Detail>
              {o.billingInterval ? <Detail label={t('detail.interval')}>{ts(`interval.${o.billingInterval}` as 'interval.MONTHLY')}</Detail> : null}
            </dl>
          </Section>

          <Section title={t('detail.invoice.title')}>
            {o.invoice ? (
              <div className="space-y-2 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <Link href={`/app/sales/invoices/${o.invoice.id}`} className="font-semibold text-brand-primary hover:underline">{o.invoice.number}</Link>
                  <Badge tone={invoicePaid ? 'success' : 'warning'}>{t(`invoiceStatus.${o.invoice.status}` as 'invoiceStatus.PAID')}</Badge>
                </p>
                <p className="tabular text-muted-foreground">
                  {formatMoney(o.invoice.total, o.currencyCode)}
                  {o.invoice.balanceDue !== undefined ? ` - ${t('detail.invoice.balance')}: ${formatMoney(o.invoice.balanceDue, o.currencyCode)}` : ''}
                </p>
                {!invoicePaid ? <p className="text-xs text-muted-foreground">{t('detail.invoice.payNote')}</p> : null}
                <Button asChild variant="outline" size="sm"><Link href={`/app/sales/invoices/${o.invoice.id}`}>{t('detail.invoice.open')}</Link></Button>
              </div>
            ) : <p className="text-sm text-muted-foreground">{t('detail.invoice.none')}</p>}
          </Section>

          <Section title={t('detail.timeline.title')}>
            <ol className="space-y-2 text-sm">
              {timeline.map((e) => (
                <li key={e.label} className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">{e.label}</span>
                  <span className="tabular">{e.at ? formatDateTime(e.at, locale) : '-'}</span>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      </div>

      <FormSheet
        open={action !== null}
        onOpenChange={(v) => (v ? undefined : close())}
        title={action === 'issue-license' ? t('actions.issueLicense') : t('actions.provision')}
        description={action === 'issue-license' ? t('actions.issueBody') : t('actions.provisionBody')}
        footer={
          <>
            <Button variant="outline" size="sm" onClick={close}>{tc('actions.cancel')}</Button>
            <Button size="sm" form="order-action-form" type="submit" disabled={run.isPending || (!invoicePaid && !force)}>{action === 'issue-license' ? t('actions.issueLicense') : t('actions.provision')}</Button>
          </>
        }
      >
        <form id="order-action-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (action) run.mutate({ action, force, reason }); }}>
          {!invoicePaid ? (
            <p role="alert" className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">{t('actions.notPaidWarning')}</p>
          ) : null}
          <div className="flex items-start gap-3">
            <Switch id="order-force" checked={force} onCheckedChange={setForce} aria-describedby="order-force-hint" />
            <div>
              <label htmlFor="order-force" className="text-sm font-medium">{t('actions.force')}</label>
              <p id="order-force-hint" className="text-xs text-muted-foreground">{t('actions.forceHint')}</p>
            </div>
          </div>
          <Field id="order-reason" label={t('actions.reason')} optionalText={ts('optional')}>
            {(aria) => <Textarea {...aria} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </form>
      </FormSheet>
    </div>
  );
}
