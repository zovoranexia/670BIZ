'use client';

import { useTranslations } from 'next-intl';
import { AlertCircle, FileText, LifeBuoy, ReceiptText, Wallet } from 'lucide-react';
import { EmptyState, ErrorState, Skeleton, StatCard, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { InvoiceStatusBadge, PortalHeading, useFormatters } from './portal-ui';
import { PORTAL, usePortalPath, type DashboardData, type PortalMe } from './portal-api';

export function PortalDashboardView() {
  const t = useTranslations('bo.portal');
  const path = usePortalPath();
  const f = useFormatters();
  const me = useResource<PortalMe>(PORTAL, '/portal/me');
  const dash = useResource<DashboardData>(PORTAL, '/portal/dashboard');
  const d = dash.data;
  const org = me.data?.organization.name ?? '';

  const sum = (rows: DashboardData['balances']) => (rows.length ? rows.map((r) => f.money(r.amount, r.currencyCode)).join(' + ') : f.money('0', d?.currency ?? 'USD'));

  return (
    <>
      <PortalHeading title={me.data ? t('dashboard.welcome', { name: me.data.user.name }) : t('dashboard.title')} subtitle={org ? t('dashboard.subtitle', { org }) : undefined} />

      {dash.error && !d ? (
        <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={t('dashboard.balanceDue')}
              value={d ? sum(d.balances) : undefined}
              hint={d ? (d.openInvoices ? t('dashboard.invoicesCount', { count: d.openInvoices }) : t('dashboard.allPaid')) : undefined}
              loading={dash.isLoading}
              icon={Wallet}
            />
            <StatCard
              label={t('dashboard.overdue')}
              value={d ? sum(d.overdue) : undefined}
              hint={d ? t('dashboard.overdueCount', { count: d.overdueInvoices }) : undefined}
              loading={dash.isLoading}
              icon={AlertCircle}
              tone={d && d.overdueInvoices > 0 ? 'danger' : 'default'}
            />
            <StatCard label={t('dashboard.openQuotes')} value={d ? String(d.openQuotes) : undefined} loading={dash.isLoading} icon={ReceiptText} />
            <StatCard label={t('dashboard.openTickets')} value={d ? String(d.openTickets) : undefined} loading={dash.isLoading} icon={LifeBuoy} />
          </div>

          <section aria-labelledby="recent-heading" className="mt-8">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="recent-heading" className="font-display text-lg font-bold">
                {t('dashboard.recentInvoices')}
              </h2>
              <Link href={path('/invoices')} className="text-sm font-semibold text-brand-primary underline-offset-4 hover:underline">
                {t('dashboard.viewAll')}
              </Link>
            </div>
            {dash.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : d && d.recentInvoices.length ? (
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
                {d.recentInvoices.map((inv) => (
                  <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <Link href={path(`/invoices/${inv.id}`)} className="inline-flex items-center gap-2 font-semibold text-brand-primary underline-offset-4 hover:underline">
                        <FileText className="h-4 w-4" aria-hidden="true" />
                        {inv.number}
                      </Link>
                      <p className="text-xs text-muted-foreground">
                        {t('invoices.due')}: {f.date(inv.dueDate)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <InvoiceStatusBadge status={inv.status} overdue={inv.overdue} />
                      <span className="tabular text-sm font-semibold">{f.money(inv.payable ? inv.balanceDue : inv.total, inv.currencyCode)}</span>
                      {inv.payable ? (
                        <Button asChild size="sm" variant="outline">
                          <Link href={path(`/invoices/${inv.id}`)}>{t('dashboard.payNow')}</Link>
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title={t('dashboard.recentEmpty')}>{t('dashboard.recentEmptyBody', { org: org || '-' })}</EmptyState>
            )}
          </section>

          <section aria-labelledby="help-heading" className="mt-8 rounded-xl border border-border bg-surface p-5 print:hidden">
            <h2 id="help-heading" className="font-display text-lg font-bold">
              {t('dashboard.needHelp')}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('dashboard.needHelpBody')}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button asChild>
                <Link href={`${path('/tickets')}?new=1`}>{t('dashboard.newRequest')}</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href={path('/statement')}>{t('dashboard.viewStatement')}</Link>
              </Button>
            </div>
          </section>
        </>
      )}
    </>
  );
}
