'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDateTime } from '@/lib/format';
import { DataTable, PageHeader, Skeleton, StatusBadge, useList, useListState, useResource, type Column } from '@/components/bo';
import { DateFilter, DebouncedInput, FilterSelect } from './logs-ui';
import type { HealthResponse, QueueCounts } from './health-types';

interface JobRow {
  id: string;
  queue: string;
  jobName: string;
  jobId: string | null;
  status: 'WAITING' | 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'DELAYED';
  attempts: number;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  createdAt: string;
}

const STATUSES = ['WAITING', 'ACTIVE', 'COMPLETED', 'FAILED', 'DELAYED'] as const;

export function JobLogView() {
  const t = useTranslations('bo.logs');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const ls = useListState({ queue: '', status: '', jobName: '', from: '', to: '' }, 25);
  const list = useList<JobRow>('logs', '/logs/jobs', ls.params);
  const health = useResource<HealthResponse>('logs', '/system/health', ['jobs']);
  const f = ls.filters;
  const queues = Object.entries(health.data?.checks.queues ?? {});

  const columns: Column<JobRow>[] = [
    { key: 'createdAt', header: t('jobs.columns.created'), cell: (r) => <span className="tabular whitespace-nowrap text-muted-foreground">{formatDateTime(r.createdAt, locale)}</span> },
    { key: 'queue', header: t('jobs.columns.queue'), cell: (r) => <span className="font-mono text-xs">{r.queue}</span> },
    {
      key: 'job',
      header: t('jobs.columns.job'),
      cell: (r) => (
        <div className="min-w-0 max-w-xs">
          <p className="truncate font-medium">{r.jobName}</p>
          {r.error ? <p className="mt-0.5 break-words text-xs text-danger"><span className="font-semibold">{t('jobs.errorLabel')}:</span> {r.error}</p> : null}
        </div>
      ),
    },
    { key: 'status', header: t('jobs.columns.status'), cell: (r) => <StatusBadge status={r.status} label={t(`jobs.status.${r.status}` as 'jobs.status.FAILED')} /> },
    { key: 'attempts', header: t('jobs.columns.attempts'), align: 'right', hideBelow: 'sm', cell: (r) => <span className="tabular">{r.attempts}</span> },
    { key: 'duration', header: t('jobs.columns.duration'), align: 'right', hideBelow: 'md', cell: (r) => <span className="tabular">{r.durationMs === null ? '-' : t('jobs.ms', { ms: r.durationMs })}</span> },
  ];

  return (
    <div className="space-y-5">
      <PageHeader title={t('jobs.title')} subtitle={t('jobs.subtitle')} />

      <section aria-labelledby="queues-h">
        <h2 id="queues-h" className="mb-2 text-sm font-semibold">{t('jobs.queues.title')}</h2>
        {health.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}</div>
        ) : queues.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{health.isError ? t('jobs.queues.unavailable') : t('jobs.queues.platformOnly')}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {queues.map(([name, q]) => (
              <Card key={name}>
                <CardHeader className="p-4 pb-2"><CardTitle className="font-mono text-sm">{name}</CardTitle></CardHeader>
                <CardContent className="p-4 pt-0 text-sm">
                  {'error' in q ? (
                    <p className="text-danger">{q.error}</p>
                  ) : (
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                      <Counter label={t('jobs.queues.waiting')} value={(q as QueueCounts).waiting} />
                      <Counter label={t('jobs.queues.active')} value={(q as QueueCounts).active} />
                      <Counter label={t('jobs.queues.failed')} value={(q as QueueCounts).failed} danger />
                      <Counter label={t('jobs.queues.delayed')} value={(q as QueueCounts).delayed} />
                    </dl>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      <DataTable
        caption={t('jobs.caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('jobs.searchPlaceholder')}
        emptyTitle={t('jobs.empty')}
        toolbar={
          <>
            <DebouncedInput value={f.queue} onChange={(v) => ls.setFilters({ queue: v })} label={t('jobs.filters.queue')} className="h-9 w-full sm:w-32" />
            <FilterSelect label={t('jobs.filters.status')} value={f.status} onChange={(v) => ls.setFilters({ status: v })}>
              <option value="">{t('jobs.filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{t(`jobs.status.${s}` as 'jobs.status.FAILED')}</option>
              ))}
            </FilterSelect>
            <DebouncedInput value={f.jobName} onChange={(v) => ls.setFilters({ jobName: v })} label={t('jobs.filters.jobName')} />
            <DateFilter label={tc('fields.from')} value={f.from} onChange={(v) => ls.setFilters({ from: v })} />
            <DateFilter label={tc('fields.to')} value={f.to} onChange={(v) => ls.setFilters({ to: v })} />
            {f.queue || f.status || f.jobName || f.from || f.to ? <Button variant="ghost" size="sm" onClick={() => ls.setFilters({ queue: '', status: '', jobName: '', from: '', to: '' })}>{tc('actions.clear')}</Button> : null}
          </>
        }
      />
    </div>
  );
}

function Counter({ label, value, danger }: { label: string; value: number; danger?: boolean }) {
  return (
    <>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`tabular text-right font-semibold ${danger && value > 0 ? 'text-danger' : ''}`}>{value}</dd>
    </>
  );
}
