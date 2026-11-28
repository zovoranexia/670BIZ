'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Banknote, CircleDollarSign, HandCoins, Landmark, TrendingUp, Wallet } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDateTime, formatMoney } from '@/lib/format';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useSession } from '@/lib/session';
import { BarsChart, TrendChart } from './charts';
import { ErrorState, PageHeader, Skeleton } from './states';
import { StatCard } from './stat-card';
import { boKey } from './use-api';

interface Summary {
  asOf: string;
  currency: string;
  fiscalYearStart: string;
  finance?: {
    revenueMtd: string; revenuePrevMonth: string; revenueChangePct: number | null;
    expensesMtd: string; expensesChangePct: number | null; netProfitMtd: string;
    revenueYtd: string; netProfitYtd: string; cashBalance: string; accountsReceivable: string; accountsPayable: string;
  };
  series?: { month: string; revenue: string; expenses: string; profit: string }[];
  invoices?: { outstanding: string; outstandingCount: number; overdue: string; overdueCount: number };
  bills?: { outstanding: string; outstandingCount: number; overdue: string; overdueCount: number };
  topCustomers?: { contactId: string; name: string; amount: string }[];
  pipeline?: { stageId: string; name: string; probability: number; count: number; value: string; weighted: string }[];
  tickets?: { open: number; urgent: number; slaBreached: number; unassigned: number };
  lowStock?: { productId: string; name: string; sku: string; quantity: string; reorderLevel: string }[];
  activity?: { id: string; action: string; entityType: string | null; at: string; user: string | null }[];
}

function Section({ title, subtitle, children, className }: { title: string; subtitle?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {subtitle ? <CardDescription>{subtitle}</CardDescription> : null}
      </CardHeader>
      <CardContent className="p-4 pt-2">{children}</CardContent>
    </Card>
  );
}

const compact = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

export function DashboardView() {
  const t = useTranslations('bo.dashboard');
  const locale = useLocale();
  const { data: user } = useSession();
  const q = useQuery({ queryKey: boKey('dashboard', user?.organizationId), queryFn: () => api<Summary>('/dashboard'), staleTime: 60_000 });

  if (q.isError) return <><PageHeader title={t('title')} /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></>;

  const d = q.data;
  const cur = d?.currency ?? 'USD';
  const money = (v: string) => formatMoney(v, cur);
  const f = d?.finance;
  const loading = q.isLoading;
  const hasAny = !!d && (d.finance || d.invoices || d.bills || d.pipeline || d.tickets || d.lowStock || d.activity);

  return (
    <div className="space-y-5">
      <PageHeader title={t('title')} subtitle={d ? t('subtitle', { date: d.asOf, currency: cur }) : undefined} />

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => <StatCard key={i} label="" loading />)}
        </div>
      ) : null}

      {d && !hasAny ? <p className="rounded-xl border border-dashed border-border-strong p-8 text-center text-sm text-muted-foreground">{t('empty.noSections')}</p> : null}

      {f ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <StatCard label={t('kpi.revenueMtd')} value={money(f.revenueMtd)} delta={f.revenueChangePct} hint={f.revenueChangePct !== null ? t('kpi.vsLastMonth') : undefined} icon={TrendingUp} />
          <StatCard label={t('kpi.expensesMtd')} value={money(f.expensesMtd)} delta={f.expensesChangePct} goodWhenDown hint={f.expensesChangePct !== null ? t('kpi.vsLastMonth') : undefined} icon={Wallet} />
          <StatCard label={t('kpi.netProfitMtd')} value={money(f.netProfitMtd)} tone={Number(f.netProfitMtd) < 0 ? 'danger' : 'default'} icon={CircleDollarSign} />
          <StatCard label={t('kpi.cash')} value={money(f.cashBalance)} icon={Landmark} />
          <StatCard label={t('kpi.receivables')} value={money(f.accountsReceivable)} icon={HandCoins} />
          <StatCard label={t('kpi.payables')} value={money(f.accountsPayable)} icon={Banknote} />
        </div>
      ) : null}

      {d?.series && f ? (
        <Section title={t('trend.title')} subtitle={t('trend.subtitle')}>
          <TrendChart
            ariaLabel={t('trend.aria')}
            xKey="month"
            data={d.series.map((s) => ({ month: s.month, revenue: Number(s.revenue), expenses: Number(s.expenses) }))}
            series={[{ key: 'revenue', label: t('trend.revenue') }, { key: 'expenses', label: t('trend.expenses'), color: 'rgb(var(--brand-accent-strong))' }]}
            format={compact}
          />
          <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">{t('kpi.revenueYtd')}</p>
              <p className="tabular font-semibold">{money(f.revenueYtd)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t('kpi.profitYtd')}</p>
              <p className="tabular font-semibold">{money(f.netProfitYtd)}</p>
            </div>
          </div>
        </Section>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        {d?.invoices ? (
          <Section title={t('invoices.title')}>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">{t('invoices.outstanding')}</dt>
                <dd className="tabular text-lg font-bold">{money(d.invoices.outstanding)}</dd>
                <dd className="text-xs text-muted-foreground">{t('invoices.count', { count: d.invoices.outstandingCount })}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t('invoices.overdue')}</dt>
                <dd className={`tabular text-lg font-bold ${d.invoices.overdueCount ? 'text-danger' : ''}`}>{money(d.invoices.overdue)}</dd>
                <dd className="text-xs text-muted-foreground">{t('invoices.count', { count: d.invoices.overdueCount })}</dd>
              </div>
            </dl>
            <Link href="/app/sales/invoices" className="mt-3 inline-block text-sm font-semibold text-brand-primary hover:underline">{t('invoices.viewAll')}</Link>
          </Section>
        ) : null}

        {d?.bills ? (
          <Section title={t('bills.title')}>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">{t('invoices.outstanding')}</dt>
                <dd className="tabular text-lg font-bold">{money(d.bills.outstanding)}</dd>
                <dd className="text-xs text-muted-foreground">{d.bills.outstandingCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t('invoices.overdue')}</dt>
                <dd className={`tabular text-lg font-bold ${d.bills.overdueCount ? 'text-danger' : ''}`}>{money(d.bills.overdue)}</dd>
                <dd className="text-xs text-muted-foreground">{d.bills.overdueCount}</dd>
              </div>
            </dl>
          </Section>
        ) : null}

        {d?.topCustomers ? (
          <Section title={t('topCustomers.title')} subtitle={t('topCustomers.subtitle')}>
            {d.topCustomers.length === 0 ? <p className="text-sm text-muted-foreground">{t('empty.noData')}</p> : (
              <ol className="space-y-2">
                {d.topCustomers.map((c, i) => (
                  <li key={c.contactId} className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="tabular w-4 text-xs text-muted-foreground">{i + 1}</span>
                      <Link href={`/app/crm/contacts/${c.contactId}`} className="truncate font-medium hover:text-brand-primary hover:underline">{c.name}</Link>
                    </span>
                    <span className="tabular font-semibold">{money(c.amount)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        ) : null}

        {d?.pipeline ? (
          <Section title={t('pipeline.title')} subtitle={t('pipeline.subtitle')}>
            {d.pipeline.every((p) => p.count === 0) ? <p className="text-sm text-muted-foreground">{t('empty.noData')}</p> : (
              <>
                <BarsChart
                  ariaLabel={t('pipeline.title')}
                  xKey="name"
                  height={180}
                  data={d.pipeline.map((p) => ({ name: p.name, value: Number(p.weighted) }))}
                  series={[{ key: 'value', label: t('pipeline.weighted') }]}
                  format={compact}
                />
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {d.pipeline.map((p) => <li key={p.stageId} className="flex justify-between"><span>{p.name} ({t('pipeline.leads', { count: p.count })})</span><span className="tabular">{money(p.value)}</span></li>)}
                </ul>
              </>
            )}
          </Section>
        ) : null}

        {d?.tickets ? (
          <Section title={t('tickets.title')}>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              {([['open', d.tickets.open, false], ['urgent', d.tickets.urgent, d.tickets.urgent > 0], ['slaBreached', d.tickets.slaBreached, d.tickets.slaBreached > 0], ['unassigned', d.tickets.unassigned, false]] as const).map(([k, v, bad]) => (
                <div key={k}>
                  <dt className="text-xs text-muted-foreground">{t(`tickets.${k}`)}</dt>
                  <dd className={`tabular text-2xl font-extrabold ${bad ? 'text-danger' : ''}`}>{v}</dd>
                </div>
              ))}
            </dl>
          </Section>
        ) : null}

        {d?.lowStock ? (
          <Section title={t('lowStock.title')} subtitle={t('lowStock.subtitle')}>
            {d.lowStock.length === 0 ? <p className="text-sm text-muted-foreground">{t('lowStock.none')}</p> : (
              <ul className="space-y-2 text-sm">
                {d.lowStock.map((s) => (
                  <li key={s.productId} className="flex items-center justify-between gap-3">
                    <Link href={`/app/inventory/products/${s.productId}`} className="min-w-0 truncate font-medium hover:text-brand-primary hover:underline">{s.name} <span className="text-xs text-muted-foreground">{s.sku}</span></Link>
                    <span className="tabular shrink-0 text-xs text-muted-foreground">{t('lowStock.onHand', { qty: Number(s.quantity), level: Number(s.reorderLevel) })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        ) : null}

        {d?.activity ? (
          <Section title={t('activity.title')} className="lg:col-span-2">
            {d.activity.length === 0 ? <p className="text-sm text-muted-foreground">{t('empty.noData')}</p> : (
              <ul className="divide-y divide-border text-sm">
                {d.activity.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0"><span className="font-mono text-xs">{a.action}</span>{a.entityType ? <span className="ml-2 text-xs text-muted-foreground">{a.entityType}</span> : null}</span>
                    <span className="text-xs text-muted-foreground">{a.user ? t('activity.by', { name: a.user }) : t('activity.system')} · {formatDateTime(a.at, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href="/app/logs/activity" className="mt-3 inline-block text-sm font-semibold text-brand-primary hover:underline">{t('activity.viewAll')}</Link>
          </Section>
        ) : null}
      </div>
      {loading ? <Skeleton className="h-64 w-full" /> : null}
    </div>
  );
}
