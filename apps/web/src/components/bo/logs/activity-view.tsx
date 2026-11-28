'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { DataTable, FormSheet, PageHeader, useList, useListState, useResource, useToast, toQuery, type Column, type Paged } from '@/components/bo';
import { DateFilter, DebouncedInput, FilterSelect, downloadText, toCsv } from './logs-ui';
import { JsonDiff } from './json-diff';

interface ActivityRow {
  id: string;
  userId: string | null;
  apiKeyId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  changes: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  user: { id: string; name: string; email: string } | null;
}
interface MemberRow {
  userId: string;
  status: string;
  user: { id: string; name: string; email: string };
}

const EXPORT_PAGE = 100;
const EXPORT_MAX = 5000;

export function ActivityLogView() {
  const t = useTranslations('bo.logs');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const toast = useToast();
  const ls = useListState({ userId: '', action: '', entityType: '', from: '', to: '' }, 25);
  const list = useList<ActivityRow>('logs', '/logs/activity', ls.params);
  const members = useResource<Paged<MemberRow>>('logs', '/members?pageSize=100');
  const [open, setOpen] = useState<ActivityRow | null>(null);
  const [exporting, setExporting] = useState(false);

  const actor = (r: ActivityRow) => r.user?.name ?? (r.apiKeyId ? t('activity.apiKey') : t('activity.system'));

  const columns: Column<ActivityRow>[] = [
    { key: 'createdAt', header: t('activity.columns.when'), cell: (r) => <span className="tabular whitespace-nowrap text-muted-foreground">{formatDateTime(r.createdAt, locale)}</span> },
    {
      key: 'user',
      header: t('activity.columns.actor'),
      cell: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{actor(r)}</p>
          {r.user ? <p className="truncate text-xs text-muted-foreground">{r.user.email}</p> : null}
        </div>
      ),
    },
    {
      key: 'action',
      header: t('activity.columns.action'),
      cell: (r) => (
        <button type="button" onClick={() => setOpen(r)} className="rounded font-mono text-xs font-semibold text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t('activity.openDetail', { action: r.action })}>
          {r.action}
        </button>
      ),
    },
    {
      key: 'entity',
      header: t('activity.columns.entity'),
      hideBelow: 'md',
      cell: (r) => (r.entityType ? <span>{r.entityType}{r.entityId ? <span className="ml-1 font-mono text-xs text-muted-foreground">{r.entityId.slice(0, 10)}</span> : null}</span> : <span className="text-muted-foreground">-</span>),
    },
    { key: 'ip', header: t('activity.columns.ip'), hideBelow: 'lg', cell: (r) => <span className="font-mono text-xs text-muted-foreground">{r.ipAddress ?? '-'}</span> },
  ];

  async function exportCsv() {
    setExporting(true);
    try {
      const { page: _p, pageSize: _s, ...filters } = ls.params;
      const rows: ActivityRow[] = [];
      let total = 0;
      for (let page = 1; rows.length < EXPORT_MAX; page++) {
        const res = await api<Paged<ActivityRow>>(`/logs/activity${toQuery({ ...filters, page, pageSize: EXPORT_PAGE })}`);
        total = res.meta.total;
        rows.push(...res.items);
        if (page >= res.meta.totalPages || res.items.length === 0) break;
      }
      const out = rows.slice(0, EXPORT_MAX);
      if (!out.length) {
        toast.error(t('activity.exportEmpty'));
        return;
      }
      downloadText(
        `activity-log-${new Date().toISOString().slice(0, 10)}.csv`,
        toCsv(
          ['Date', 'Actor', 'Email', 'Action', 'Entity type', 'Entity id', 'IP address', 'Changes'],
          out.map((r) => [r.createdAt, r.user?.name ?? (r.apiKeyId ? 'API key' : 'System'), r.user?.email, r.action, r.entityType, r.entityId, r.ipAddress, r.changes == null ? '' : JSON.stringify(r.changes)]),
        ),
      );
      toast.success(total > EXPORT_MAX ? t('activity.exportTruncated', { count: out.length, total }) : t('activity.exportDone', { count: out.length }));
    } catch {
      toast.error(t('activity.exportFailed'));
    } finally {
      setExporting(false);
    }
  }

  const f = ls.filters;
  const users = members.data?.items ?? [];
  const toolbar = (
    <>
      {members.isError ? (
        <DebouncedInput value={f.userId} onChange={(v) => ls.setFilters({ userId: v })} label={t('activity.filters.userId')} />
      ) : (
        <FilterSelect label={t('activity.filters.user')} value={f.userId} onChange={(v) => ls.setFilters({ userId: v })}>
          <option value="">{t('activity.filters.allUsers')}</option>
          {users.map((m) => (
            <option key={m.userId} value={m.userId}>{m.user.name}</option>
          ))}
        </FilterSelect>
      )}
      <DebouncedInput value={f.action} onChange={(v) => ls.setFilters({ action: v })} label={t('activity.filters.action')} placeholder={t('activity.filters.actionPlaceholder')} />
      <DebouncedInput value={f.entityType} onChange={(v) => ls.setFilters({ entityType: v })} label={t('activity.filters.entityType')} placeholder={t('activity.filters.entityPlaceholder')} />
      <DateFilter label={tc('fields.from')} value={f.from} onChange={(v) => ls.setFilters({ from: v })} />
      <DateFilter label={tc('fields.to')} value={f.to} onChange={(v) => ls.setFilters({ to: v })} />
      {f.userId || f.action || f.entityType || f.from || f.to ? (
        <Button variant="ghost" size="sm" onClick={() => ls.setFilters({ userId: '', action: '', entityType: '', from: '', to: '' })}>{tc('actions.clear')}</Button>
      ) : null}
    </>
  );

  return (
    <div>
      <PageHeader
        title={t('activity.title')}
        subtitle={t('activity.subtitle')}
        actions={
          <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting} aria-busy={exporting}>
            <Download className="h-4 w-4" aria-hidden="true" />
            {exporting ? t('activity.exporting') : tc('actions.exportCsv')}
          </Button>
        }
      />
      <DataTable
        caption={t('activity.caption')}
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
        searchPlaceholder={t('activity.searchPlaceholder')}
        toolbar={toolbar}
        emptyTitle={t('activity.empty')}
      />
      <FormSheet
        open={!!open}
        onOpenChange={(o) => (o ? undefined : setOpen(null))}
        title={t('activity.detail.title')}
        description={open?.action}
        width="lg"
        footer={<Button variant="outline" size="sm" onClick={() => setOpen(null)}>{tc('actions.close')}</Button>}
      >
        {open ? (
          <div className="space-y-5">
            <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
              <Item label={t('activity.detail.when')}>{formatDateTime(open.createdAt, locale)}</Item>
              <Item label={t('activity.detail.actor')}>{actor(open)}{open.user ? <span className="block text-xs text-muted-foreground">{open.user.email}</span> : null}</Item>
              <Item label={t('activity.detail.action')}><span className="font-mono text-xs">{open.action}</span></Item>
              <Item label={t('activity.detail.entity')}>{open.entityType ?? '-'}{open.entityId ? <span className="block break-all font-mono text-xs text-muted-foreground">{open.entityId}</span> : null}</Item>
              <Item label={t('activity.detail.ip')}><span className="font-mono text-xs">{open.ipAddress ?? '-'}</span></Item>
              <Item label={t('activity.detail.userAgent')}><span className="break-all text-xs">{open.userAgent ?? '-'}</span></Item>
            </dl>
            <section aria-labelledby="changes-h">
              <h3 id="changes-h" className="mb-2 text-sm font-semibold">{t('activity.detail.changes')}</h3>
              <JsonDiff changes={open.changes} />
            </section>
          </div>
        ) : null}
      </FormSheet>
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}
