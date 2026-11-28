'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { bytesToMb, hubApi, pct, type HostingSubscription } from '@/lib/hub-api';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { EmptyState, Meter, PageHeader, QueryError, Skeleton, StatusBadge } from './hub-ui';

function SubscriptionBlock({ sub: s }: { sub: HostingSubscription }) {
  const t = useTranslations('hub.hosting');
  const tp = useTranslations('pricing');
  const tc = useTranslations('common');
  const locale = useLocale();
  const i = s.instance;
  const dash = '-';
  const uptime = pct(i?.uptimePercent30d);
  const disk = pct(i?.diskUsagePercent);
  const cpu = pct(i?.cpuPercent);
  const memory = pct(i?.memoryPercent);

  const rows: [string, string][] = i
    ? [
        [t('domain'), i.domain ?? s.customDomain ?? dash],
        [t('region'), i.region ?? dash],
        [t('version'), i.appVersion ? `v${i.appVersion}` : dash],
        [t('uptime'), uptime === null ? dash : `${uptime.toFixed(2)}%`],
        [t('lastBackup'), i.lastBackupAt ? formatDateTime(i.lastBackupAt, locale) : dash],
        [t('sslExpires'), i.sslExpiresAt ? formatDate(i.sslExpiresAt, locale) : dash],
      ]
    : [];

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardContent className="p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-muted-foreground">{t('subscription')} {s.number}</p>
              <h2 className="font-display text-xl font-extrabold">{tp.has(`plans.${s.plan.key}.name` as never) ? tp(`plans.${s.plan.key}.name` as never) : s.plan.name}</h2>
            </div>
            <StatusBadge status={s.status} label={t(`subscriptionStatus.${s.status}`)} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
            <div><dt className="text-xs text-muted-foreground">{t('amount')}</dt><dd className="tabular mt-0.5 font-bold">{formatMoney(s.amount, s.currencyCode)}{s.billingInterval === 'MONTHLY' ? tc('perMonth') : tc('perYear')}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('interval')}</dt><dd className="mt-0.5 font-semibold">{s.billingInterval === 'MONTHLY' ? t('monthly') : t('annual')}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('nextInvoice')}</dt><dd className="mt-0.5 font-semibold">{formatDate(s.currentPeriodEnd, locale)}</dd></div>
          </dl>
        </CardContent>
      </Card>

      {i ? (
        <>
          <Card>
            <CardContent className="p-6">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">{t('server')}</p>
                  <h2 className="truncate font-mono text-lg font-bold">{i.name}</h2>
                </div>
                <StatusBadge status={i.status} label={t(`instanceStatus.${i.status}`)} />
              </div>
              <div className="mt-5 space-y-3.5">
                {disk !== null ? <Meter label={t('disk')} value={disk} tone={disk > 85 ? 'danger' : disk > 70 ? 'warning' : 'brand'} /> : null}
                {cpu !== null ? <Meter label={t('cpu')} value={cpu} /> : null}
                {memory !== null ? <Meter label={t('memory')} value={memory} /> : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
                {rows.map(([k, v]) => (<div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-0.5 truncate font-semibold">{v}</dd></div>))}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <h2 className="font-display text-lg font-extrabold">{t('backups')}</h2>
              {i.backups.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">{t('noBackups')}</p> : (
                <ul className="mt-4 divide-y divide-border">
                  {i.backups.map((b) => {
                    const ok = b.status === 'SUCCESS';
                    return (
                      <li key={b.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                        <span className="flex items-center gap-2">
                          {ok ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" /> : <XCircle className="h-4 w-4 text-danger" aria-hidden="true" />}
                          {formatDateTime(b.takenAt, locale)}
                        </span>
                        <span className="tabular text-xs text-muted-foreground">{b.sizeBytes !== null ? `${bytesToMb(b.sizeBytes).toFixed(1)} MB · ` : ''}{ok ? t('backupOk') : t('backupFailed')}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">{t('noInstance')}</CardContent>
        </Card>
      )}
    </div>
  );
}

export function HostingView() {
  const t = useTranslations('hub.hosting');
  const q = useQuery({ queryKey: ['hub', 'hosting'], queryFn: hubApi.hosting });

  if (q.isLoading) return (<><PageHeader title={t('title')} /><Skeleton className="h-96" /></>);
  if (q.isError) return (<><PageHeader title={t('title')} /><QueryError error={q.error} onRetry={() => void q.refetch()} /></>);
  if (!q.data?.length) return (<><PageHeader title={t('title')} /><EmptyState>{t('empty')}</EmptyState></>);

  return (
    <>
      <PageHeader title={t('title')} />
      <div className="space-y-10">
        {q.data.map((s) => <SubscriptionBlock key={s.id} sub={s} />)}
      </div>
    </>
  );
}
