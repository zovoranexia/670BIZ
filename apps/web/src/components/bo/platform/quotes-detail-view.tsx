'use client';

import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { formatCents, formatDateTime, formatMoney } from '@/lib/format';
import { PageHeader, Skeleton, StatusBadge, useCan, useResource } from '@/components/bo';
import { Detail, PlatformError, Section, useMembers } from './platform-ui';
import { QUOTE_STATUSES, type QuoteRow, type QuoteStatus } from './quotes-shared';
import { useQuoteUpdate } from './quotes-view';

interface BreakdownLine {
  kind: string;
  ref: string;
  quantity: number;
  unitCents: number;
  totalCents: number;
  recurring: boolean;
}
const KINDS = ['setup', 'addon', 'hosting', 'users', 'license', 'renewal'] as const;

function breakdownLines(b: unknown): BreakdownLine[] {
  const lines = (b as { lines?: unknown } | null)?.lines;
  return Array.isArray(lines) ? (lines as BreakdownLine[]).filter((l) => l && typeof l.totalCents === 'number') : [];
}

const selectClass = 'h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function QuoteRequestDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.platform.quotes');
  const ts = useTranslations('bo.platform.shared');
  const locale = useLocale();
  const canManage = useCan('quote_request:manage');
  const q = useResource<QuoteRow>('platform', `/licensing/quote-requests/${id}`);
  const { members, nameOf } = useMembers();
  const update = useQuoteUpdate();
  const r = q.data;

  if (q.error && !r) return <><PageHeader title={t('detail.title')} /><PlatformError error={q.error} onRetry={() => void q.refetch()} /></>;
  if (!r) return <div className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-64 w-full" /></div>;

  const lines = breakdownLines(r.estimateBreakdown);
  const total = (k: 'oneTime' | 'recurring' | 'firstYear') => ((r.estimateBreakdown as Record<string, unknown> | null)?.[k] as string | undefined) ?? null;
  const yes = (v: boolean) => <Badge tone={v ? 'brand' : 'neutral'}>{v ? ts('yes') : ts('no')}</Badge>;

  return (
    <div className="space-y-4">
      <Link href="/app/platform/quote-requests" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t('detail.back')}
      </Link>
      <PageHeader
        title={`${r.number} - ${r.companyName}`}
        subtitle={t('detail.received', { date: formatDateTime(r.createdAt, locale) })}
        actions={<StatusBadge status={r.status} label={t(`status.${r.status}` as 'status.NEW')} />}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Section title={t('detail.request')}>
            <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <Detail label={t('detail.company')}>{r.companyName}</Detail>
              <Detail label={t('detail.contactName')}>{r.contactName}</Detail>
              <Detail label={t('detail.email')}><a className="text-brand-primary hover:underline" href={`mailto:${r.email}`}>{r.email}</a></Detail>
              <Detail label={t('detail.phone')}>{r.phone}</Detail>
              <Detail label={t('detail.country')}>{r.country}</Detail>
              <Detail label={t('detail.industry')}>{r.industry}</Detail>
              <Detail label={t('detail.employees')}>{r.employeeCount ?? '-'}</Detail>
              <Detail label={t('detail.users')}>{r.userCount ?? '-'}</Detail>
              <Detail label={t('detail.plan')}>{r.plan?.name ?? t('noPlan')}</Detail>
              <Detail label={t('detail.interval')}>{t(`interval.${r.desiredBillingInterval}` as 'interval.MONTHLY')}</Detail>
              <Detail label={t('detail.locale')}>{r.preferredLocale.toUpperCase()}</Detail>
              <Detail label={t('detail.modules')}>{r.selectedModules.length ? r.selectedModules.join(', ') : '-'}</Detail>
              <Detail label={t('detail.addons')} className="sm:col-span-2">{r.addonKeys.length ? <span className="flex flex-wrap gap-1.5">{r.addonKeys.map((k) => <Badge key={k}>{k}</Badge>)}</span> : '-'}</Detail>
            </dl>
            <dl className="mt-4 grid gap-3 border-t border-border pt-3 sm:grid-cols-3">
              <Detail label={t('detail.needs.dataMigration')}>{yes(r.needsDataMigration)}</Detail>
              <Detail label={t('detail.needs.gatewayIntegration')}>{yes(r.needsGatewayIntegration)}</Detail>
              <Detail label={t('detail.needs.training')}>{yes(r.needsTraining)}</Detail>
            </dl>
            {r.message ? (
              <div className="mt-4 border-t border-border pt-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('detail.message')}</p>
                <p className="mt-1 whitespace-pre-wrap text-sm">{r.message}</p>
              </div>
            ) : null}
          </Section>

          <Section title={t('detail.estimate.title')}>
            <dl className="grid gap-3 sm:grid-cols-3">
              <Detail label={t('detail.estimate.setup')}><span className="tabular text-base font-semibold">{formatMoney(r.estimatedSetupFee, r.currencyCode)}</span></Detail>
              <Detail label={t('detail.estimate.hosting', { interval: t(`interval.${r.desiredBillingInterval}` as 'interval.MONTHLY') })}><span className="tabular text-base font-semibold">{formatMoney(r.estimatedHostingFee, r.currencyCode)}</span></Detail>
              <Detail label={t('detail.estimate.firstYear')}><span className="tabular text-base font-semibold">{total('firstYear') ? formatMoney(total('firstYear')!, r.currencyCode) : '-'}</span></Detail>
            </dl>
            {lines.length ? (
              <div className="mt-4 overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[26rem] text-sm">
                  <caption className="sr-only">{t('detail.estimate.caption')}</caption>
                  <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2">{t('detail.estimate.item')}</th>
                      <th scope="col" className="px-3 py-2">{t('detail.estimate.kind')}</th>
                      <th scope="col" className="px-3 py-2 text-right">{t('detail.estimate.qty')}</th>
                      <th scope="col" className="px-3 py-2 text-right">{t('detail.estimate.amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {lines.map((l, i) => (
                      <tr key={`${l.ref}-${i}`}>
                        <td className="px-3 py-2 font-medium">{l.ref}</td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {(KINDS as readonly string[]).includes(l.kind) ? t(`detail.estimate.kinds.${l.kind}` as 'detail.estimate.kinds.setup') : l.kind}
                          {l.recurring ? ` (${t('detail.estimate.recurring')})` : ''}
                        </td>
                        <td className="tabular px-3 py-2 text-right">{l.quantity}</td>
                        <td className="tabular px-3 py-2 text-right">{formatCents(l.totalCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </Section>

          {r.utm && Object.keys(r.utm).length ? (
            <Section title={t('detail.utm')}>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {Object.entries(r.utm).map(([k, v]) => <Detail key={k} label={k}>{String(v)}</Detail>)}
              </dl>
            </Section>
          ) : null}
        </div>

        <div className="space-y-4">
          <Section title={t('detail.pipeline')}>
            <div className="space-y-3">
              <label className="block text-sm font-medium">
                {t('detail.statusLabel')}
                <select
                  className={`mt-1.5 w-full ${selectClass}`}
                  value={r.status}
                  disabled={!canManage || update.isPending}
                  onChange={(e) => update.mutate({ id: r.id, status: e.target.value as QuoteStatus })}
                >
                  {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}` as 'status.NEW')}</option>)}
                </select>
              </label>
              <label className="block text-sm font-medium">
                {t('detail.assignedTo')}
                <select
                  className={`mt-1.5 w-full ${selectClass}`}
                  value={r.assignedToId ?? ''}
                  disabled={!canManage || update.isPending}
                  onChange={(e) => update.mutate({ id: r.id, assignedToId: e.target.value || null })}
                >
                  <option value="">{t('unassigned')}</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  {r.assignedToId && !nameOf(r.assignedToId) ? <option value={r.assignedToId}>{r.assignedToId}</option> : null}
                </select>
              </label>
            </div>
          </Section>

          <Section title={t('detail.convert.title')}>
            {r.convertedOrderId ? (
              <>
                <p className="text-sm">{t('detail.convert.done')}</p>
                <Button asChild variant="outline" size="sm" className="mt-3"><Link href={`/app/platform/orders/${r.convertedOrderId}`}>{t('detail.convert.openOrder')}</Link></Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{t('detail.convert.body')}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {canManage && r.status !== 'WON' ? (
                    <Button size="sm" disabled={update.isPending} onClick={() => update.mutate({ id: r.id, status: 'WON' })}>{t('detail.convert.markWon')}</Button>
                  ) : null}
                  <Button asChild variant="outline" size="sm"><Link href="/app/platform/orders">{t('detail.convert.goOrders')}</Link></Button>
                </div>
              </>
            )}
            {r.contact ? (
              <p className="mt-3 text-sm">
                {t('detail.linkedContact')}: <Link href={`/app/crm/contacts/${r.contact.id}`} className="font-semibold text-brand-primary hover:underline">{r.contact.name}</Link>
              </p>
            ) : null}
          </Section>
        </div>
      </div>
    </div>
  );
}
