'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus, Settings2, X } from 'lucide-react';
import { boKey, Can, DataTable, PageHeader, RowLink, useCan, useList, useListState, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { TicketFormSheet } from './ticket-form';
import { ContactPicker, PRIORITIES, PriorityBadge, SlaBadge, TICKET_STATUSES, TicketStatusBadge, useLookups, usePriorityLabel, useStatusLabel, type TicketRow } from './support-shared';

interface Stats {
  open: number;
  mine: number;
  unassigned: number;
  urgent: number;
  pending: number;
  onHold: number;
  breached: number;
  atRisk: number;
}

type Filters = { status: string; priority: string; departmentId: string; assignee: string; sla: string; contactId: string };
const BLANK: Filters = { status: '', priority: '', departmentId: '', assignee: '', sla: '', contactId: '' };

/** Quick filters ("saved views"): a named combination of the filters below. */
const VIEWS = [
  { key: 'open', filters: { status: 'active' }, stat: 'open' },
  { key: 'mine', filters: { status: 'active', assignee: 'mine' }, stat: 'mine' },
  { key: 'unassigned', filters: { status: 'active', assignee: 'unassigned' }, stat: 'unassigned' },
  { key: 'atRisk', filters: { sla: 'atRisk' }, stat: 'atRisk' },
  { key: 'breached', filters: { sla: 'breached' }, stat: 'breached' },
  { key: 'urgent', filters: { status: 'active', priority: 'URGENT' }, stat: 'urgent' },
  { key: 'all', filters: {}, stat: null },
] as const satisfies readonly { key: string; filters: Partial<Filters>; stat: keyof Stats | null }[];

const sameFilters = (a: Filters, b: Partial<Filters>) => (Object.keys(BLANK) as (keyof Filters)[]).filter((k) => k !== 'departmentId' && k !== 'contactId').every((k) => (a[k] || '') === (b[k] || ''));

export function TicketsView() {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const statusLabel = useStatusLabel();
  const priorityLabel = usePriorityLabel();
  const canContacts = useCan('contact:read');
  const canDepartments = useCan('support_department:read');
  const sp = useSearchParams();
  const initialContact = sp.get('contactId') ?? '';
  const ls = useListState<Filters>({ ...BLANK, status: initialContact ? '' : 'active', contactId: initialContact });
  const list = useList<TicketRow>('tickets', '/support/tickets', ls.params);
  const stats = useQuery({ queryKey: boKey('tickets', 'stats'), queryFn: () => api<Stats>('/support/tickets/stats'), refetchInterval: 60_000 });
  const { departments, agents } = useLookups();
  const [creating, setCreating] = useState(false);
  const f = ls.filters;

  const activeView = VIEWS.find((v) => sameFilters(f, v.filters))?.key ?? null;
  const hasExtra = !!(f.departmentId || f.contactId);

  const cols = useMemo<Column<TicketRow>[]>(
    () => [
      { key: 'number', header: t('columns.number'), sortable: true, cell: (r) => <RowLink href={`/app/support/tickets/${r.id}`}>{r.number}</RowLink> },
      {
        key: 'subject',
        header: t('columns.subject'),
        sortable: true,
        className: 'max-w-[22rem]',
        cell: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium">{r.subject}</p>
            <p className="truncate text-xs text-muted-foreground">{r.contact?.name ?? r.requesterName ?? r.requesterEmail ?? '—'}</p>
          </div>
        ),
      },
      { key: 'status', header: t('columns.status'), sortable: true, cell: (r) => <TicketStatusBadge status={r.status} /> },
      { key: 'priority', header: t('columns.priority'), sortable: true, hideBelow: 'sm', cell: (r) => <PriorityBadge priority={r.priority} /> },
      { key: 'sla', header: t('columns.sla'), hideBelow: 'md', cell: (r) => <SlaBadge sla={r.sla} status={r.status} /> },
      { key: 'assignee', header: t('columns.assignee'), hideBelow: 'lg', cell: (r) => (r.assignee ? r.assignee.name : <span className="text-muted-foreground">{t('unassigned')}</span>) },
      { key: 'department', header: t('columns.department'), hideBelow: 'lg', cell: (r) => r.department?.name ?? <span className="text-muted-foreground">—</span> },
      { key: 'lastActivityAt', header: t('columns.updated'), sortable: true, hideBelow: 'md', cell: (r) => <span className="tabular text-muted-foreground">{formatDateTime(r.lastActivityAt, locale)}</span> },
    ],
    [t, locale],
  );

  const applyView = (filters: Partial<Filters>) => ls.setFilters({ ...BLANK, departmentId: f.departmentId, contactId: f.contactId, ...filters });

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            {canDepartments ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/app/support/departments">
                  <Settings2 className="h-4 w-4" aria-hidden="true" />
                  {t('departments.manage')}
                </Link>
              </Button>
            ) : null}
            <Can permission="ticket:create">
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('newTicket')}
              </Button>
            </Can>
          </>
        }
      />

      <div role="group" aria-label={t('views.label')} className="mb-3 flex flex-wrap gap-2">
        {VIEWS.map((v) => {
          const count = v.stat && stats.data ? stats.data[v.stat] : null;
          const on = activeView === v.key;
          return (
            <button
              key={v.key}
              type="button"
              aria-pressed={on}
              onClick={() => applyView(v.filters)}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? 'border-brand-primary bg-brand-tint text-brand-primary' : 'border-border bg-surface text-foreground hover:bg-surface-sunken'}`}
            >
              {t(`views.${v.key}` as 'views.open')}
              {count !== null ? (
                <span className={`tabular rounded-full px-1.5 text-xs ${v.key === 'breached' && count > 0 ? 'bg-danger-soft text-danger' : 'bg-surface-sunken text-muted-foreground'}`}>{count}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/support/tickets/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        sort={ls.sort}
        onSort={ls.toggleSort}
        emptyTitle={t('empty.title')}
        emptyBody={t('empty.body')}
        emptyAction={
          <Can permission="ticket:create">
            <Button size="sm" onClick={() => setCreating(true)}>
              {t('newTicket')}
            </Button>
          </Can>
        }
        toolbar={
          <>
            <Select aria-label={t('filters.status')} value={f.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{t('filters.allStatuses')}</option>
              <option value="active">{t('views.open')}</option>
              {TICKET_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filters.priority')} value={f.priority} onChange={(e) => ls.setFilters({ priority: e.target.value })} className="h-9 w-auto min-w-[8rem]">
              <option value="">{t('filters.allPriorities')}</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {priorityLabel(p)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filters.department')} value={f.departmentId} onChange={(e) => ls.setFilters({ departmentId: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{t('filters.allDepartments')}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filters.assignee')} value={f.assignee} onChange={(e) => ls.setFilters({ assignee: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{t('filters.anyAssignee')}</option>
              <option value="mine">{t('views.mine')}</option>
              <option value="unassigned">{t('unassigned')}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filters.sla')} value={f.sla} onChange={(e) => ls.setFilters({ sla: e.target.value })} className="h-9 w-auto min-w-[8rem]">
              <option value="">{t('filters.anySla')}</option>
              <option value="atRisk">{t('sla.atRisk')}</option>
              <option value="breached">{t('sla.breached')}</option>
            </Select>
            {canContacts ? (
              <div className="w-full sm:w-56">
                {f.contactId ? (
                  <ContactFilterChip contactId={f.contactId} onClear={() => ls.setFilters({ contactId: '' })} clearLabel={t('filters.clearCustomer')} />
                ) : (
                  <ContactPicker id="tk-filter-contact" value={null} onChange={(c) => ls.setFilters({ contactId: c?.id ?? '' })} placeholder={t('filters.customer')} clearLabel={t('filters.clearCustomer')} className="[&_input]:h-9" />
                )}
              </div>
            ) : null}
            {f.status || f.priority || f.assignee || f.sla || hasExtra ? (
              <Button variant="ghost" size="sm" onClick={() => ls.setFilters({ ...BLANK })}>
                <X className="h-4 w-4" aria-hidden="true" />
                {tc('actions.reset')}
              </Button>
            ) : null}
          </>
        }
      />

      <TicketFormSheet open={creating} onOpenChange={setCreating} />
    </>
  );
}

function ContactFilterChip({ contactId, onClear, clearLabel }: { contactId: string; onClear: () => void; clearLabel: string }) {
  const q = useQuery({ queryKey: boKey('contacts', 'chip', contactId), queryFn: () => api<{ contact: { name: string } }>(`/crm/contacts/${contactId}`), staleTime: 60_000 });
  return (
    <div className="flex h-9 items-center justify-between gap-2 rounded-lg border border-border-strong bg-surface px-3 text-sm">
      <span className="truncate font-medium">{q.data?.contact.name ?? '…'}</span>
      <button type="button" aria-label={clearLabel} onClick={onClear} className="rounded p-0.5 hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
