'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Download, Globe, KeyRound, LifeBuoy, Receipt, Server } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { hubApi, noteLines, type InstanceStatus } from '@/lib/hub-api';
import { formatDate } from '@/lib/format';
import { PageHeader, QueryError, Skeleton, StatusBadge } from './hub-ui';

/** Worst instance status first, so a single degraded server is not hidden by a healthy one. */
const SEVERITY: InstanceStatus[] = ['OFFLINE', 'DEGRADED', 'MAINTENANCE', 'PROVISIONING', 'ONLINE', 'DECOMMISSIONED'];

export function OverviewView() {
  const t = useTranslations('hub');
  const locale = useLocale();
  const overview = useQuery({ queryKey: ['hub', 'overview'], queryFn: hubApi.overview });
  const hostingEnabled = (overview.data?.hosting.total ?? 0) > 0;
  const hosting = useQuery({ queryKey: ['hub', 'hosting'], queryFn: hubApi.hosting, enabled: hostingEnabled });
  const releases = useQuery({ queryKey: ['hub', 'releases'], queryFn: hubApi.releases });

  const o = overview.data;
  const latest = o?.latestRelease ?? null;
  const notes = noteLines(releases.data?.items.find((r) => r.version === latest?.version)?.releaseNotes);
  const worst = hosting.data
    ?.flatMap((s) => (s.instance ? [s.instance.status] : []))
    .sort((x, y) => SEVERITY.indexOf(x) - SEVERITY.indexOf(y))[0];
  const hostingValue = !o?.hosting.total ? '-' : worst ? <StatusBadge status={worst} label={t(`hosting.instanceStatus.${worst}`)} /> : hosting.isLoading ? <Skeleton className="h-7 w-16" /> : '-';

  const stats = [
    { icon: KeyRound, label: t('overview.activeLicenses'), value: String(o?.licenses.active ?? 0) },
    { icon: Globe, label: t('overview.domainsBound'), value: String(o?.activations.active ?? 0) },
    { icon: Server, label: t('overview.hostingStatus'), value: hostingValue },
    { icon: Receipt, label: t('overview.openInvoices'), value: String(o?.invoices.unpaidCount ?? 0) },
  ];

  if (overview.isError) return (<><PageHeader title={t('nav.overview')} subtitle={t('subtitle')} /><QueryError error={overview.error} onRetry={() => void overview.refetch()} /></>);
  const loading = overview.isLoading;

  return (
    <>
      <PageHeader title={t('nav.overview')} subtitle={t('subtitle')} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((s) => (
          <Card key={s.label}>
            <CardContent className="flex items-start gap-4 p-5">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-tint text-brand-primary">
                <s.icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground">{s.label}</p>
                {loading ? <Skeleton className="mt-2 h-7 w-16" /> : <div className="tabular mt-1 font-display text-2xl font-extrabold">{s.value}</div>}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardContent className="p-6">
            <h2 className="font-display text-lg font-extrabold">{t('overview.latestRelease')}</h2>
            {loading ? <Skeleton className="mt-4 h-20" /> : latest ? (
              <div className="mt-4">
                <p className="font-mono text-xl font-bold">v{latest.version}</p>
                <p className="mt-1 text-sm text-muted-foreground">{formatDate(latest.publishedAt, locale)}</p>
                <ul className="mt-4 list-inside list-disc space-y-1 text-sm text-muted-foreground">
                  {notes.map((n) => <li key={n}>{n}</li>)}
                </ul>
              </div>
            ) : <p className="mt-4 text-sm text-muted-foreground">{t('overview.noRelease')}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <h2 className="font-display text-lg font-extrabold">{t('overview.quickActions')}</h2>
            <div className="mt-4 flex flex-col gap-2">
              {[
                { href: '/client-hub/licenses', label: t('overview.bindDomain'), icon: Globe },
                { href: '/client-hub/downloads', label: t('overview.downloadLatest'), icon: Download },
                { href: '/client-hub/tickets', label: t('overview.newTicket'), icon: LifeBuoy },
              ].map((a) => (
                <Button key={a.href} asChild variant="outline" className="justify-between">
                  <Link href={a.href}>
                    <span className="flex items-center gap-2"><a.icon className="h-4 w-4" aria-hidden="true" />{a.label}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
