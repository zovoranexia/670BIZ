'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, KanbanSquare, List, MoreHorizontal, Plus, Settings2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input, Select } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { DataTable, ErrorState, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, boKey, toQuery, useApiMutation, useCan, useList, useListState, useResource, useToast, type Column } from '@/components/bo';
import { Initials, useBaseCurrency, useOwners, type Lead, type Stage } from './crm-shared';
import { ConvertSheet, LostSheet, StageManagerSheet, useStages } from './lead-actions';
import { LeadFormSheet } from './lead-form';

interface BoardColumn {
  stageId: string;
  name: string;
  type: 'OPEN' | 'WON' | 'LOST';
  probability: number;
  sortOrder: number;
  count: number;
  totalValue: string;
  weightedValue: string;
  leads: Lead[];
  hasMore: boolean;
}
interface Board {
  stages: BoardColumn[];
  totals: { count: number; totalValue: string; weightedValue: string };
}

type View = 'board' | 'list';

export function LeadsView() {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const canCreate = useCan('lead:create');
  const canManageStages = useCan('lead:update');
  const owners = useOwners('lead');
  const base = useBaseCurrency();
  const { stages } = useStages();
  const [view, setView] = useState<View>('board');
  const [ownerId, setOwnerId] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [formStage, setFormStage] = useState<string | undefined>();
  const [stagesOpen, setStagesOpen] = useState(false);
  const [listStage, setListStage] = useState('');

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <div role="group" aria-label={t('view.label')} className="inline-flex rounded-lg border border-border-strong bg-surface p-0.5">
              {(['board', 'list'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${view === v ? 'bg-brand-primary text-brand-primary-fg' : 'text-foreground hover:bg-surface-sunken'}`}
                >
                  {v === 'board' ? <KanbanSquare className="h-4 w-4" aria-hidden="true" /> : <List className="h-4 w-4" aria-hidden="true" />}
                  {t(`view.${v}`)}
                </button>
              ))}
            </div>
            {canManageStages ? (
              <Button variant="outline" size="sm" onClick={() => setStagesOpen(true)}>
                <Settings2 className="h-4 w-4" aria-hidden="true" />
                {t('stages.manage')}
              </Button>
            ) : null}
            {canCreate ? (
              <Button
                size="sm"
                onClick={() => {
                  setFormStage(undefined);
                  setFormOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('new')}
              </Button>
            ) : null}
          </>
        }
      />

      {view === 'board' ? (
        <BoardView
          stages={stages}
          ownerId={ownerId}
          setOwnerId={setOwnerId}
          owners={owners}
          base={base}
          onAdd={(stageId) => {
            setFormStage(stageId);
            setFormOpen(true);
          }}
          onShowList={(stageId) => {
            setListStage(stageId);
            setView('list');
          }}
        />
      ) : (
        <ListView stages={stages} ownerId={ownerId} setOwnerId={setOwnerId} owners={owners} base={base} stageFilter={listStage} setStageFilter={setListStage} />
      )}

      <LeadFormSheet open={formOpen} onOpenChange={setFormOpen} stages={stages} defaultStageId={formStage} />
      <StageManagerSheet open={stagesOpen} onOpenChange={setStagesOpen} stages={stages} />
      <span className="sr-only">{tc('table.loading')}</span>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ board
function BoardView({
  stages,
  ownerId,
  setOwnerId,
  owners,
  base,
  onAdd,
  onShowList,
}: {
  stages: Stage[];
  ownerId: string;
  setOwnerId: (v: string) => void;
  owners: { id: string; name: string }[];
  base: string;
  onAdd: (stageId: string) => void;
  onShowList: (stageId: string) => void;
}) {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const canUpdate = useCan('lead:update');
  const canCreate = useCan('lead:create');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [perStage, setPerStage] = useState(30);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [lostLead, setLostLead] = useState<Lead | null>(null);
  const [convertLead, setConvertLead] = useState<Lead | null>(null);
  const [editLead, setEditLead] = useState<Lead | null>(null);

  const path = `/crm/leads/board${toQuery({ ownerId, q, perStage })}`;
  const board = useResource<Board>('leads', path);
  const colorOf = useMemo(() => new Map(stages.map((s) => [s.id, s.color])), [stages]);

  useEffect(() => {
    const h = window.setTimeout(() => setQ(search.trim()), 300);
    return () => window.clearTimeout(h);
  }, [search]);

  const move = useApiMutation<{ lead: Lead; stage: BoardColumn }>({
    resource: ['leads', 'lead-stages'],
    mutationFn: ({ lead, stage }) => api(`/crm/leads/${lead.id}/move`, { method: 'POST', body: { stageId: stage.stageId } }),
    silentError: true,
  });

  const requestMove = (lead: Lead, target: BoardColumn) => {
    if (!canUpdate || lead.stageId === target.stageId) return;
    if (lead.convertedContactId) {
      toast.error(t('errors.converted'));
      return;
    }
    if (target.type === 'LOST') {
      setLostLead(lead);
      return;
    }
    const key = boKey('leads', 'one', path);
    const previous = qc.getQueryData<Board>(key);
    if (previous) {
      qc.setQueryData<Board>(key, {
        ...previous,
        stages: previous.stages.map((c) => {
          if (c.stageId === lead.stageId) return { ...c, count: c.count - 1, leads: c.leads.filter((l) => l.id !== lead.id) };
          if (c.stageId === target.stageId) return { ...c, count: c.count + 1, leads: [{ ...lead, stageId: target.stageId, status: target.type === 'WON' ? 'CONVERTED' : 'OPEN' } as Lead, ...c.leads] };
          return c;
        }),
      });
    }
    move.mutate(
      { lead, stage: target },
      {
        onSuccess: () => setAnnounce(t('moved', { name: lead.name, stage: target.name })),
        onError: (e) => {
          if (previous) qc.setQueryData(key, previous);
          void qc.invalidateQueries({ queryKey: ['bo', 'leads'] });
          toast.error((e as { message?: string }).message || tc('errors.generic'));
        },
      },
    );
  };

  const totals = board.data?.totals;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label={t('totals.open')} value={totals ? String(totals.count) : undefined} loading={!totals} />
        <StatCard label={t('totals.value')} value={totals ? formatMoney(totals.totalValue, base) : undefined} loading={!totals} />
        <StatCard label={t('totals.weighted')} value={totals ? formatMoney(totals.weightedValue, base) : undefined} hint={t('totals.weightedHint')} loading={!totals} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" aria-label={t('search')} placeholder={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-full sm:w-64" />
        {owners.length ? (
          <Select aria-label={t('fields.owner')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="h-9 w-auto min-w-36">
            <option value="">{t('anyOwner')}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        ) : null}
        {canUpdate ? <p className="text-xs text-muted-foreground">{t('dragHint')}</p> : null}
      </div>

      <div aria-live="polite" className="sr-only">
        {announce}
      </div>

      {board.isError && !board.data ? <ErrorState error={board.error} onRetry={() => void board.refetch()} /> : null}
      {!board.data && !board.isError ? (
        <div className="flex gap-3 overflow-hidden" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-72 w-72 shrink-0" />
          ))}
        </div>
      ) : null}

      {board.data ? (
        <div className="flex gap-3 overflow-x-auto pb-3" role="list" aria-label={t('title')}>
          {board.data.stages.map((col) => (
            <section
              key={col.stageId}
              role="listitem"
              aria-label={col.name}
              onDragOver={(e) => {
                if (dragging && canUpdate) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setOver(col.stageId);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((cur) => (cur === col.stageId ? null : cur));
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = e.dataTransfer.getData('text/plain') || dragging;
                setOver(null);
                setDragging(null);
                const lead = board.data!.stages.flatMap((c) => c.leads).find((l) => l.id === id);
                if (lead) requestMove(lead, col);
              }}
              className={`flex w-72 shrink-0 flex-col rounded-xl border bg-surface-sunken/60 ${over === col.stageId ? 'border-brand-primary ring-2 ring-ring' : 'border-border'}`}
            >
              <header className="border-b border-border p-3" style={colorOf.get(col.stageId) ? { borderTop: `3px solid ${colorOf.get(col.stageId)}` } : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="truncate font-display text-sm font-bold">{col.name}</h2>
                  <Badge tone="neutral">{col.count}</Badge>
                </div>
                <p className="tabular mt-1 text-xs text-muted-foreground">
                  {formatMoney(col.totalValue, base)} · {t('weightedShort', { value: formatMoney(col.weightedValue, base), pct: col.probability })}
                </p>
              </header>
              <ul className="flex min-h-24 flex-1 flex-col gap-2 p-2">
                {col.leads.map((lead) => (
                  <LeadCard
                    key={lead.id}
                    lead={lead}
                    stages={board.data!.stages}
                    base={base}
                    canUpdate={canUpdate}
                    dragging={dragging === lead.id}
                    onDragStart={() => setDragging(lead.id)}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    onMove={(target) => requestMove(lead, target)}
                    onLost={() => setLostLead(lead)}
                    onConvert={() => setConvertLead(lead)}
                    onEdit={() => setEditLead(lead)}
                  />
                ))}
                {col.leads.length === 0 ? <li className="px-2 py-6 text-center text-xs text-muted-foreground">{t('emptyColumn')}</li> : null}
              </ul>
              <footer className="flex items-center justify-between gap-2 border-t border-border p-2">
                {col.hasMore ? (
                  perStage < 100 ? (
                    <Button variant="ghost" size="sm" onClick={() => setPerStage((n) => Math.min(100, n + 30))}>
                      {t('showMore', { count: col.count - col.leads.length })}
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => onShowList(col.stageId)}>
                      {t('openInList')}
                    </Button>
                  )
                ) : (
                  <span />
                )}
                {canCreate && col.type === 'OPEN' ? (
                  <Button variant="ghost" size="sm" aria-label={t('addTo', { stage: col.name })} onClick={() => onAdd(col.stageId)}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </Button>
                ) : null}
              </footer>
            </section>
          ))}
        </div>
      ) : null}

      <LostSheet lead={lostLead} open={!!lostLead} onOpenChange={(o) => (o ? undefined : setLostLead(null))} onDone={() => setAnnounce(t('lost.announce', { name: lostLead?.name ?? '' }))} />
      <ConvertSheet lead={convertLead} open={!!convertLead} onOpenChange={(o) => (o ? undefined : setConvertLead(null))} onDone={(r) => router.push(`/app/crm/contacts/${r.contact.id}`)} />
      <LeadFormSheet open={!!editLead} onOpenChange={(o) => (o ? undefined : setEditLead(null))} lead={editLead} stages={stages} />
    </div>
  );
}

function LeadCard({
  lead,
  stages,
  base,
  canUpdate,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
  onLost,
  onConvert,
  onEdit,
}: {
  lead: Lead;
  stages: BoardColumn[];
  base: string;
  canUpdate: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (s: BoardColumn) => void;
  onLost: () => void;
  onConvert: () => void;
  onEdit: () => void;
}) {
  const t = useTranslations('bo.crm.leads');
  const locale = useLocale();
  const canConvert = useCan('lead:convert');
  const converted = !!lead.convertedContactId;
  const overdue = lead.nextFollowUpAt && lead.status === 'OPEN' && new Date(lead.nextFollowUpAt).getTime() < Date.now();
  return (
    <li
      draggable={canUpdate && !converted}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', lead.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={`rounded-lg border border-border bg-surface p-3 shadow-sm ${canUpdate && !converted ? 'cursor-grab active:cursor-grabbing' : ''} ${dragging ? 'opacity-40' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/app/crm/leads/${lead.id}`} className="block truncate text-sm font-semibold hover:text-brand-primary hover:underline">
            {lead.name}
          </Link>
          {lead.company ? <p className="truncate text-xs text-muted-foreground">{lead.company}</p> : null}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mr-1.5 -mt-1 h-8 w-8 shrink-0" aria-label={t('card.actions', { name: lead.name })}>
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
            <DropdownMenuItem asChild>
              <Link href={`/app/crm/leads/${lead.id}`}>{t('card.open')}</Link>
            </DropdownMenuItem>
            {canUpdate ? <DropdownMenuItem onSelect={onEdit}>{t('card.edit')}</DropdownMenuItem> : null}
            {canUpdate && !converted ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t('card.moveTo')}</DropdownMenuLabel>
                {stages.map((s) => (
                  <DropdownMenuItem key={s.stageId} disabled={s.stageId === lead.stageId} onSelect={() => onMove(s)}>
                    {s.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                {lead.status !== 'LOST' ? <DropdownMenuItem onSelect={onLost}>{t('card.markLost')}</DropdownMenuItem> : null}
              </>
            ) : null}
            {canConvert && !converted && lead.status !== 'LOST' ? <DropdownMenuItem onSelect={onConvert}>{t('card.convert')}</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {lead.expectedValue ? <span className="tabular font-semibold">{formatMoney(lead.expectedValue, lead.currencyCode ?? base)}</span> : null}
        <Badge tone={lead.score >= 70 ? 'success' : lead.score >= 40 ? 'warning' : 'neutral'}>{t('card.score', { score: lead.score })}</Badge>
        {lead.status === 'LOST' ? <Badge tone="danger">{t('status.LOST')}</Badge> : null}
        {converted ? <Badge tone="success">{t('card.converted')}</Badge> : null}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {lead.nextFollowUpAt && lead.status === 'OPEN' ? (
          <span className={`inline-flex items-center gap-1 ${overdue ? 'font-semibold text-danger' : ''}`}>
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            {overdue ? `${t('card.overdue')}: ` : ''}
            {formatDate(lead.nextFollowUpAt, locale, { day: '2-digit', month: 'short' })}
          </span>
        ) : (
          <span />
        )}
        {lead.owner ? (
          <span className="inline-flex items-center gap-1.5" title={lead.owner.name}>
            <Initials name={lead.owner.name} />
            <span className="sr-only">{lead.owner.name}</span>
          </span>
        ) : null}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------------------------------------ list
function ListView({
  stages,
  ownerId,
  setOwnerId,
  owners,
  base,
  stageFilter,
  setStageFilter,
}: {
  stages: Stage[];
  ownerId: string;
  setOwnerId: (v: string) => void;
  owners: { id: string; name: string }[];
  base: string;
  stageFilter: string;
  setStageFilter: (v: string) => void;
}) {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canCreate = useCan('lead:create');
  const ls = useListState({ status: '' });
  const list = useList<Lead>('leads', '/crm/leads', { ...ls.params, stageId: stageFilter, ownerId });

  const cols: Column<Lead>[] = [
    {
      key: 'name',
      header: t('fields.name'),
      cell: (l) => (
        <div className="min-w-0">
          <RowLink href={`/app/crm/leads/${l.id}`}>{l.name}</RowLink>
          {l.company ? <div className="truncate text-xs text-muted-foreground">{l.company}</div> : null}
        </div>
      ),
    },
    { key: 'stage', header: t('fields.stage'), cell: (l) => l.stage?.name ?? '' },
    { key: 'status', header: tc('fields.status'), cell: (l) => <StatusBadge status={l.status} label={t(`status.${l.status}`)} /> },
    { key: 'value', header: t('fields.expectedValue'), align: 'right', hideBelow: 'sm', cell: (l) => (l.expectedValue ? formatMoney(l.expectedValue, l.currencyCode ?? base) : '') },
    { key: 'score', header: t('fields.score'), align: 'right', hideBelow: 'md', cell: (l) => <span className="tabular">{l.score}</span> },
    { key: 'owner', header: t('fields.owner'), hideBelow: 'lg', cell: (l) => l.owner?.name ?? '' },
    { key: 'follow', header: t('fields.nextFollowUp'), hideBelow: 'lg', cell: (l) => (l.nextFollowUpAt ? formatDate(l.nextFollowUpAt, locale) : '') },
  ];

  return (
    <DataTable
      caption={t('title')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(l) => l.id}
      rowHref={(l) => `/app/crm/leads/${l.id}`}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      search={ls.search}
      onSearch={ls.setSearch}
      emptyTitle={t('empty')}
      emptyBody={canCreate ? t('emptyBody') : undefined}
      toolbar={
        <>
          <Select aria-label={t('fields.stage')} value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} className="h-9 w-auto min-w-36">
            <option value="">{t('anyStage')}</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-32">
            <option value="">{t('anyStatus')}</option>
            {(['OPEN', 'CONVERTED', 'LOST'] as const).map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </Select>
          {owners.length ? (
            <Select aria-label={t('fields.owner')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="h-9 w-auto min-w-36">
              <option value="">{t('anyOwner')}</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          ) : null}
        </>
      }
    />
  );
}
