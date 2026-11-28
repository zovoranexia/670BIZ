'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MinusCircle, Pause, Play, RefreshCw, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { ErrorState, PageHeader, Skeleton, boKey } from '@/components/bo';
import { queueLevel, worst, type Check, type HealthResponse, type Level, type QueueCounts } from './health-types';

const REFRESH_MS = 15_000;
type Shown = Level | 'disabled';

const ICON = { ok: CheckCircle2, degraded: AlertTriangle, down: XCircle, disabled: MinusCircle } as const;
const TONE = { ok: 'success', degraded: 'warning', down: 'danger', disabled: 'neutral' } as const;

/** Icon + text label: status is never conveyed by colour alone. */
function Status({ level }: { level: Shown }) {
  const t = useTranslations('bo.logs.health.status');
  const Icon = ICON[level];
  return (
    <Badge tone={TONE[level]} className="text-sm">
      <Icon className="h-4 w-4" aria-hidden="true" />
      {t(level)}
    </Badge>
  );
}

function checkLevel(c: Check): Shown {
  return c.status === 'ok' ? 'ok' : c.status === 'disabled' ? 'disabled' : 'down';
}

export function SystemHealthView() {
  const t = useTranslations('bo.logs.health');
  const locale = useLocale();
  const [auto, setAuto] = useState(true);
  const q = useQuery({
    queryKey: boKey('logs', 'health'),
    queryFn: ({ signal }) => api<HealthResponse>('/system/health', { signal }),
    refetchInterval: auto ? REFRESH_MS : false,
    refetchIntervalInBackground: false,
  });

  if (q.isError && !q.data) return <><PageHeader title={t('title')} /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></>;

  const h = q.data;
  const queues = Object.entries(h?.checks.queues ?? {});
  const queueLevels = queues.map(([, v]) => queueLevel(v));
  // The API reports database/redis; an idle worker with waiting jobs is derived here from the queue counts.
  const overall: Level = h ? worst(h.status, ...queueLevels) : 'ok';
  const workersMax = Math.max(0, ...queues.map(([, v]) => ('error' in v ? 0 : (v.workers ?? 0))));
  const hasWorkerInfo = queues.some(([, v]) => !('error' in v) && v.workers !== undefined);
  const lastJob = h?.checks.worker;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Button variant="outline" size="sm" aria-pressed={auto} onClick={() => setAuto((v) => !v)}>
              {auto ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
              {auto ? t('pause') : t('resume')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching} aria-busy={q.isFetching}>
              <RefreshCw className={`h-4 w-4 ${q.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
              {t('refresh')}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm">
        {h ? (
          <>
            <span className="text-sm font-semibold">{t('overall')}</span>
            <Status level={overall} />
            <span className="text-xs text-muted-foreground">{t('checkedAt', { time: formatDate(h.checkedAt, locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}</span>
            <span className="text-xs text-muted-foreground">{auto ? t('autoOn', { seconds: REFRESH_MS / 1000 }) : t('autoOff')}</span>
          </>
        ) : (
          <Skeleton className="h-6 w-64" />
        )}
        {q.isError && h ? <span role="alert" className="text-xs font-medium text-danger">{t('refreshFailed')}</span> : null}
      </div>
      {/* Announces changes only: the text is identical across refreshes while the status is unchanged. */}
      <p className="sr-only" role="status" aria-live="polite">{h ? t('announce', { status: t(`status.${overall}` as 'status.ok') }) : ''}</p>

      {!h ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <ServiceCard title={t('cards.database')} check={h.checks.database} />
          <ServiceCard title={t('cards.redis')} check={h.checks.redis} />

          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
              <CardTitle className="text-base">{t('cards.worker')}</CardTitle>
              <Status level={hasWorkerInfo ? (workersMax > 0 ? 'ok' : 'degraded') : lastJob?.lastJobAt ? 'ok' : 'disabled'} />
            </CardHeader>
            <CardContent className="space-y-1 p-4 pt-1 text-sm">
              {hasWorkerInfo ? (
                <p>{workersMax > 0 ? t('worker.connected', { count: workersMax }) : t('worker.none')}</p>
              ) : (
                <p className="text-muted-foreground">{t('worker.platformOnly')}</p>
              )}
              <p className="text-muted-foreground">
                {lastJob?.lastJobAt ? t('worker.lastJob', { time: formatDateTime(lastJob.lastJobAt, locale), status: lastJob.lastJobStatus ?? '-' }) : t('worker.noJobs')}
              </p>
            </CardContent>
          </Card>

          <Card className="sm:col-span-2 xl:col-span-2">
            <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
              <CardTitle className="text-base">{t('cards.queues')}</CardTitle>
              {queues.length ? <Status level={worst('ok', ...queueLevels)} /> : <Status level="disabled" />}
            </CardHeader>
            <CardContent className="p-4 pt-1">
              {queues.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('queues.platformOnly')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[26rem] text-sm">
                    <caption className="sr-only">{t('queues.caption')}</caption>
                    <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th scope="col" className="py-1.5 pr-2">{t('queues.queue')}</th>
                        <th scope="col" className="px-2 py-1.5 text-right">{t('queues.waiting')}</th>
                        <th scope="col" className="px-2 py-1.5 text-right">{t('queues.active')}</th>
                        <th scope="col" className="px-2 py-1.5 text-right">{t('queues.failed')}</th>
                        <th scope="col" className="px-2 py-1.5 text-right">{t('queues.delayed')}</th>
                        <th scope="col" className="px-2 py-1.5 text-right">{t('queues.workers')}</th>
                        <th scope="col" className="py-1.5 pl-2">{t('queues.state')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {queues.map(([name, v]) => (
                        <tr key={name}>
                          <th scope="row" className="py-1.5 pr-2 text-left font-mono text-xs font-semibold">{name}</th>
                          {'error' in v ? (
                            <td colSpan={5} className="px-2 py-1.5 text-danger">{v.error}</td>
                          ) : (
                            <QueueCells q={v} />
                          )}
                          <td className="py-1.5 pl-2"><Status level={queueLevel(v)} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {queueLevels.includes('degraded') ? <p className="mt-2 text-xs text-warning">{t('queues.degradedHint')}</p> : null}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-4 pb-2"><CardTitle className="text-base">{t('cards.failedJobs')}</CardTitle></CardHeader>
            <CardContent className="p-4 pt-1">
              {h.checks.failedJobsLast24h === null ? (
                <p className="text-sm text-muted-foreground">{t('unavailable')}</p>
              ) : (
                <>
                  <p className={`tabular font-display text-3xl font-extrabold ${h.checks.failedJobsLast24h > 0 ? 'text-danger' : ''}`}>{h.checks.failedJobsLast24h}</p>
                  <p className="text-xs text-muted-foreground">{t('failedHint')}</p>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function QueueCells({ q }: { q: QueueCounts }) {
  return (
    <>
      <td className="tabular px-2 py-1.5 text-right">{q.waiting}</td>
      <td className="tabular px-2 py-1.5 text-right">{q.active}</td>
      <td className={`tabular px-2 py-1.5 text-right ${q.failed > 0 ? 'font-semibold text-danger' : ''}`}>{q.failed}</td>
      <td className="tabular px-2 py-1.5 text-right">{q.delayed}</td>
      <td className="tabular px-2 py-1.5 text-right">{q.workers ?? '-'}</td>
    </>
  );
}

function ServiceCard({ title, check }: { title: string; check: Check }) {
  const t = useTranslations('bo.logs.health');
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <Status level={checkLevel(check)} />
      </CardHeader>
      <CardContent className="space-y-1 p-4 pt-1 text-sm">
        {check.status === 'ok' ? <p className="tabular text-muted-foreground">{t('latency', { ms: check.latencyMs ?? 0 })}</p> : null}
        {check.status === 'disabled' ? <p className="text-muted-foreground">{t('redisDisabled')}</p> : null}
        {check.error ? <p className="break-words text-danger">{check.error}</p> : null}
      </CardContent>
    </Card>
  );
}
