'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Kanban, Table2 } from 'lucide-react';
import { Input } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/utils';
import { DataTable, EmptyState, PageHeader, RowLink, Skeleton, StatusBadge, useApiMutation, useCan, useList, useListState, type Column } from '@/components/bo';
import { PlatformError, useMembers } from './platform-ui';
import { QUOTE_STATUSES, type QuoteRow, type QuoteStatus } from './quotes-shared';

const BOARD_LIMIT = 100;
type ViewMode = 'board' | 'table';

function Estimate({ q }: { q: QuoteRow }) {
  const t = useTranslations('bo.platform.quotes');
  const setup = Number(q.estimatedSetupFee);
  const hosting = Number(q.estimatedHostingFee);
  if (!setup && !hosting) return <span className="text-muted-foreground">-</span>;
  return (
    <span className="tabular">
      {setup ? formatMoney(q.estimatedSetupFee, q.currencyCode) : null}
      {setup && hosting ? ' + ' : null}
      {hosting ? <>{formatMoney(q.estimatedHostingFee, q.currencyCode)}<span className="text-xs text-muted-foreground">{t('perInterval', { interval: t(`interval.${q.desiredBillingInterval}` as 'interval.MONTHLY') })}</span></> : null}
    </span>
  );
}

/** Change the status / assignee of a request (shared by the board, the table and the detail page). */
export function useQuoteUpdate() {
  const t = useTranslations('bo.platform.quotes');
  return useApiMutation<{ id: string; status?: QuoteStatus; assignedToId?: string | null }>({
    resource: 'platform',
    mutationFn: ({ id, ...body }) => api(`/licensing/quote-requests/${id}`, { method: 'PATCH', body }),
    successMessage: t('toast.updated'),
  });
}

export function QuoteRequestsView() {
  const t = useTranslations('bo.platform.quotes');
  const [mode, setMode] = useState<ViewMode>('board');
  const canManage = useCan('quote_request:manage');
  const { members, nameOf } = useMembers();
  const ls = useListState({ status: '', assignedToId: '' }, 25);
  const update = useQuoteUpdate();
  const locale = useLocale();

  const boardParams = { page: 1, pageSize: BOARD_LIMIT, q: ls.q, assignedToId: ls.filters.assignedToId };
  const board = useList<QuoteRow>('platform', '/licensing/quote-requests', boardParams, { enabled: mode === 'board' });
  const table = useList<QuoteRow>('platform', '/licensing/quote-requests', ls.params, { enabled: mode === 'table' });

  // Optimistic placement while the PATCH is in flight, and a polite announcement for assistive technology.
  const [overrides, setOverrides] = useState<Record<string, QuoteStatus>>({});
  const [announce, setAnnounce] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<QuoteStatus | null>(null);

  const move = (row: QuoteRow, status: QuoteStatus) => {
    if (status === (overrides[row.id] ?? row.status)) return;
    setOverrides((o) => ({ ...o, [row.id]: status }));
    update.mutate(
      { id: row.id, status },
      {
        onSuccess: () => setAnnounce(t('board.moved', { number: row.number, status: t(`status.${status}` as 'status.NEW') })),
        onSettled: () => setOverrides((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== row.id)) as Record<string, QuoteStatus>),
      },
    );
  };

  const assigneeFilter = (
    <select
      aria-label={t('filters.assignee')}
      value={ls.filters.assignedToId}
      onChange={(e) => ls.setFilters({ assignedToId: e.target.value })}
      className="h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <option value="">{t('filters.allAssignees')}</option>
      {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>
  );

  const toggle = (
    <div role="group" aria-label={t('view.label')} className="inline-flex rounded-lg border border-border-strong bg-surface p-0.5">
      {(['board', 'table'] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => setMode(m)}
          className={cn('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', mode === m ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground hover:text-foreground')}
        >
          {m === 'board' ? <Kanban className="h-4 w-4" aria-hidden="true" /> : <Table2 className="h-4 w-4" aria-hidden="true" />}
          {t(`view.${m}` as 'view.board')}
        </button>
      ))}
    </div>
  );

  const columns: Column<QuoteRow>[] = [
    { key: 'number', header: t('columns.number'), cell: (r) => <RowLink href={`/app/platform/quote-requests/${r.id}`}>{r.number}</RowLink> },
    { key: 'company', header: t('columns.company'), cell: (r) => <div><p className="font-medium">{r.companyName}</p><p className="text-xs text-muted-foreground">{r.contactName}</p></div> },
    { key: 'plan', header: t('columns.plan'), hideBelow: 'md', cell: (r) => r.plan?.name ?? <span className="text-muted-foreground">-</span> },
    { key: 'estimate', header: t('columns.estimate'), hideBelow: 'lg', cell: (r) => <Estimate q={r} /> },
    { key: 'status', header: t('columns.status'), cell: (r) => <StatusBadge status={r.status} label={t(`status.${r.status}` as 'status.NEW')} /> },
    { key: 'assignee', header: t('columns.assignee'), hideBelow: 'md', cell: (r) => nameOf(r.assignedToId) ?? <span className="text-muted-foreground">{t('unassigned')}</span> },
    { key: 'createdAt', header: t('columns.created'), hideBelow: 'sm', cell: (r) => <span className="tabular text-muted-foreground">{formatDate(r.createdAt, locale)}</span> },
  ];

  const items = board.data?.items ?? [];
  const placed = (r: QuoteRow): QuoteStatus => overrides[r.id] ?? r.status;

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={toggle} />
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>

      {mode === 'table' ? (
        <DataTable
          caption={t('caption')}
          columns={columns}
          data={table.data}
          loading={table.isLoading}
          fetching={table.isFetching}
          error={table.error}
          onRetry={() => void table.refetch()}
          rowKey={(r) => r.id}
          rowHref={(r) => `/app/platform/quote-requests/${r.id}`}
          onPage={ls.setPage}
          onPageSize={ls.setPageSize}
          search={ls.search}
          onSearch={ls.setSearch}
          searchPlaceholder={t('searchPlaceholder')}
          emptyTitle={t('empty')}
          toolbar={
            <>
              <select
                aria-label={t('filters.status')}
                value={ls.filters.status}
                onChange={(e) => ls.setFilters({ status: e.target.value })}
                className="h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">{t('filters.allStatuses')}</option>
                {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}` as 'status.NEW')}</option>)}
              </select>
              {assigneeFilter}
            </>
          }
        />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input type="search" value={ls.search} onChange={(e) => ls.setSearch(e.target.value)} placeholder={t('searchPlaceholder')} aria-label={t('searchPlaceholder')} className="h-9 w-full sm:w-72" />
            {assigneeFilter}
          </div>
          {board.error && !board.data ? (
            <PlatformError error={board.error} onRetry={() => void board.refetch()} />
          ) : board.isLoading ? (
            <div className="flex gap-3 overflow-x-auto">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-64 w-64 shrink-0" />)}</div>
          ) : items.length === 0 ? (
            <EmptyState title={t('empty')}>{t('emptyBody')}</EmptyState>
          ) : (
            <>
              {board.data && board.data.meta.total > BOARD_LIMIT ? <p className="text-xs text-muted-foreground">{t('board.limited', { shown: BOARD_LIMIT, total: board.data.meta.total })}</p> : null}
              <div className="flex items-start gap-3 overflow-x-auto pb-3">
                {QUOTE_STATUSES.map((status) => {
                  const cards = items.filter((r) => placed(r) === status);
                  return (
                    <section
                      key={status}
                      aria-label={`${t(`status.${status}` as 'status.NEW')} (${cards.length})`}
                      onDragOver={canManage ? (e) => { e.preventDefault(); setOverCol(status); } : undefined}
                      onDragLeave={canManage ? () => setOverCol((c) => (c === status ? null : c)) : undefined}
                      onDrop={
                        canManage
                          ? (e) => {
                              e.preventDefault();
                              setOverCol(null);
                              const id = e.dataTransfer.getData('text/plain') || dragId;
                              const row = items.find((r) => r.id === id);
                              if (row) move(row, status);
                              setDragId(null);
                            }
                          : undefined
                      }
                      className={cn('w-64 shrink-0 rounded-xl border bg-surface-sunken p-2 transition-colors', overCol === status ? 'border-brand-primary bg-brand-tint' : 'border-border')}
                    >
                      <h2 className="mb-2 flex items-center justify-between px-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                        {t(`status.${status}` as 'status.NEW')}
                        <span className="tabular rounded-full bg-surface px-2 py-0.5 text-foreground">{cards.length}</span>
                      </h2>
                      <ul className="space-y-2">
                        {cards.length === 0 ? <li className="rounded-lg border border-dashed border-border-strong p-3 text-center text-xs text-muted-foreground">{canManage ? t('board.dropHere') : t('board.noCards')}</li> : null}
                        {cards.map((r) => (
                          <li
                            key={r.id}
                            draggable={canManage}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/plain', r.id);
                              e.dataTransfer.effectAllowed = 'move';
                              setDragId(r.id);
                            }}
                            onDragEnd={() => { setDragId(null); setOverCol(null); }}
                            className={cn('rounded-lg border border-border bg-surface p-3 text-sm shadow-sm', canManage && 'cursor-grab active:cursor-grabbing', dragId === r.id && 'opacity-50')}
                          >
                            <Link href={`/app/platform/quote-requests/${r.id}`} className="font-semibold hover:text-brand-primary hover:underline">{r.companyName}</Link>
                            <p className="text-xs text-muted-foreground">{r.number} - {r.contactName}</p>
                            <p className="mt-1 text-xs">{r.plan?.name ?? t('noPlan')}</p>
                            <p className="mt-0.5 text-xs"><Estimate q={r} /></p>
                            <p className="mt-1 text-xs text-muted-foreground">{nameOf(r.assignedToId) ?? t('unassigned')} - {formatDate(r.createdAt, locale)}</p>
                            {canManage ? (
                              <label className="mt-2 block text-xs">
                                <span className="sr-only">{t('board.moveTo', { number: r.number })}</span>
                                <select
                                  aria-label={t('board.moveTo', { number: r.number })}
                                  value={placed(r)}
                                  onChange={(e) => move(r, e.target.value as QuoteStatus)}
                                  className="h-8 w-full rounded-md border border-border-strong bg-surface px-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}` as 'status.NEW')}</option>)}
                                </select>
                              </label>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>
              {canManage ? <p className="text-xs text-muted-foreground">{t('board.hint')}</p> : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}
