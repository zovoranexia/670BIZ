'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CalendarDays, GripVertical, ListChecks, MessageSquare, MoreHorizontal, Plus } from 'lucide-react';
import { boKey, DataTable, ErrorState, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useList, useListState, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { TaskSheet } from './task-sheet';
import { Avatar, PersonSelect, ProjectSelect, priorityTone, PRIORITIES, TASK_STATUSES, usePriorityLabel, useStatusLabel, type TaskRow, type TaskStatus } from './work-common';
import { todayIn } from './work-dates';

type Columns = Record<TaskStatus, TaskRow[]>;
interface BoardData {
  columns: Columns;
  totals: Record<TaskStatus, number>;
}
export interface TaskFilters {
  projectId: string;
  assigneeId: string; // '' | 'me' | 'unassigned' | userId
  priority: string;
  q: string;
}

const isOverdue = (t: TaskRow, today: string) => !!t.dueDate && t.status !== 'DONE' && t.dueDate < today;

// ------------------------------------------------------------------------------------------------ board
function TaskCard({
  task, today, index, column, canMove, onOpen, onMove, onDragStart, onDragEnd, dragging,
}: {
  task: TaskRow;
  today: string;
  index: number;
  column: TaskRow[];
  canMove: boolean;
  onOpen: () => void;
  onMove: (to: TaskStatus, index: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  dragging: boolean;
}) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const statusLabel = useStatusLabel('task');
  const priorityLabel = usePriorityLabel();
  const colIdx = TASK_STATUSES.indexOf(task.status);
  const overdue = isOverdue(task, today);

  const onKey = (e: React.KeyboardEvent) => {
    if (!canMove || !e.altKey) return;
    if (e.key === 'ArrowRight' && colIdx < TASK_STATUSES.length - 1) (e.preventDefault(), onMove(TASK_STATUSES[colIdx + 1]!, Number.MAX_SAFE_INTEGER));
    else if (e.key === 'ArrowLeft' && colIdx > 0) (e.preventDefault(), onMove(TASK_STATUSES[colIdx - 1]!, Number.MAX_SAFE_INTEGER));
    else if (e.key === 'ArrowUp' && index > 0) (e.preventDefault(), onMove(task.status, index - 1));
    else if (e.key === 'ArrowDown' && index < column.length - 1) (e.preventDefault(), onMove(task.status, index + 1));
  };

  return (
    <li
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      data-task-id={task.id}
      className={cn('group rounded-lg border border-border bg-surface p-3 shadow-sm transition-opacity', dragging ? 'opacity-40' : '', canMove ? 'cursor-grab active:cursor-grabbing' : '')}
    >
      <div className="flex items-start gap-1.5">
        {canMove ? <GripVertical className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden="true" /> : null}
        <button type="button" onClick={onOpen} onKeyDown={onKey} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown" className="min-w-0 flex-1 rounded text-left text-sm font-semibold hover:text-brand-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {task.title}
        </button>
        {canMove ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={t('tasks.board.moveMenu', { title: task.title })}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t('tasks.board.moveTo')}</DropdownMenuLabel>
              {TASK_STATUSES.filter((s) => s !== task.status).map((s) => (
                <DropdownMenuItem key={s} onSelect={() => onMove(s, Number.MAX_SAFE_INTEGER)}>
                  {statusLabel(s)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(task.status, index - 1)}>
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
                {t('tasks.board.moveUp')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={index >= column.length - 1} onSelect={() => onMove(task.status, index + 1)}>
                <ArrowDown className="h-4 w-4" aria-hidden="true" />
                {t('tasks.board.moveDown')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {task.project ? (
          <span className="inline-flex items-center gap-1 rounded bg-surface-sunken px-1.5 py-0.5 font-medium text-muted-foreground">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: task.project.color ?? 'rgb(var(--brand-primary))' }} aria-hidden="true" />
            {task.project.code}
          </span>
        ) : null}
        <Badge tone={priorityTone(task.priority)}>{priorityLabel(task.priority)}</Badge>
        {task.dueDate ? (
          <span className={cn('inline-flex items-center gap-1', overdue ? 'font-semibold text-danger' : 'text-muted-foreground')}>
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            {overdue ? <span className="sr-only">{t('tasks.overdue')}: </span> : null}
            {formatDate(task.dueDate, locale, { day: '2-digit', month: 'short' })}
          </span>
        ) : null}
        {task.subtaskCount ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground" title={t('tasks.board.subtasks')}>
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular">{task.doneSubtaskCount}/{task.subtaskCount}</span>
          </span>
        ) : null}
        {task.commentCount ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground" title={t('tasks.board.comments')}>
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular">{task.commentCount}</span>
          </span>
        ) : null}
        {task.assignee ? (
          <span className="ml-auto">
            <Avatar person={task.assignee} />
            <span className="sr-only">{task.assignee.name}</span>
          </span>
        ) : null}
      </div>
    </li>
  );
}

export function TaskBoard({ filters, onOpen, onCreate }: { filters: TaskFilters; onOpen: (id: string) => void; onCreate: (status: TaskStatus) => void }) {
  const t = useTranslations('bo.work');
  const statusLabel = useStatusLabel('task');
  const canMove = useCan('task:update');
  const canCreate = useCan('task:create');
  const params = useMemo(
    () => ({ projectId: filters.projectId || undefined, assigneeId: filters.assigneeId && filters.assigneeId !== 'unassigned' ? filters.assigneeId : undefined, priority: filters.priority || undefined, q: filters.q || undefined }),
    [filters],
  );
  const board = useQuery({
    queryKey: boKey('tasks', 'board', params),
    queryFn: ({ signal }) => {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
      return api<BoardData>(`/work/tasks/board${sp.size ? `?${sp}` : ''}`, { signal });
    },
  });
  const [cols, setCols] = useState<Columns | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: TaskStatus; index: number } | null>(null);
  const [announce, setAnnounce] = useState('');
  const today = todayIn();
  const refs = useRef<Record<string, HTMLUListElement | null>>({});
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    if (!board.data) return;
    const c = board.data.columns;
    // "unassigned" is a client-side narrowing of the board data
    setCols(filters.assigneeId === 'unassigned' ? (Object.fromEntries(TASK_STATUSES.map((s) => [s, c[s].filter((x) => !x.assigneeId)])) as Columns) : c);
  }, [board.data, filters.assigneeId]);

  // A card moved to another column is a new element: give the keyboard focus back to it.
  useEffect(() => {
    const id = refocus.current;
    if (!id || !cols) return;
    const el = document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"] button`);
    if (el) {
      refocus.current = null;
      el.focus();
    }
  }, [cols]);

  const move = useApiMutation<{ id: string; status: TaskStatus; afterId?: string; beforeId?: string }>({
    resource: ['tasks', 'projects', 'calendar'],
    mutationFn: ({ id, ...body }) => api(`/work/tasks/${id}/move`, { method: 'POST', body }),
  });

  /** Optimistically place `task` at `index` of column `to` (index is clamped), then persist with neighbour anchors. */
  const moveTask = (task: TaskRow, to: TaskStatus, index: number, keepFocus = false) => {
    if (!cols) return;
    if (keepFocus) refocus.current = task.id;
    const source = cols[task.status].filter((x) => x.id !== task.id);
    const dest = to === task.status ? source : cols[to].filter((x) => x.id !== task.id);
    const at = Math.max(0, Math.min(index, dest.length));
    const prev = dest[at - 1];
    const next = dest[at];
    const moved: TaskRow = { ...task, status: to, completedAt: to === 'DONE' ? (task.completedAt ?? new Date().toISOString()) : null };
    const nextCols: Columns = { ...cols, [task.status]: source, [to]: [...dest.slice(0, at), moved, ...dest.slice(at)] };
    setCols(nextCols);
    setAnnounce(t('tasks.board.moved', { title: task.title, status: statusLabel(to), position: at + 1, total: dest.length + 1 }));
    move.mutate({ id: task.id, status: to, afterId: prev?.id, beforeId: next?.id }, { onError: () => void board.refetch() });
  };

  /** Drop index from the pointer position: before the first card whose midpoint is below the pointer. */
  const indexAt = (status: TaskStatus, clientY: number): number => {
    const list = refs.current[status];
    const cards = list ? Array.from(list.querySelectorAll<HTMLElement>('[data-task-id]')) : [];
    const visible = cards.filter((c) => c.dataset.taskId !== dragId);
    for (let i = 0; i < visible.length; i++) {
      const r = visible[i]!.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return i;
    }
    return visible.length;
  };

  if (board.isLoading || !cols) {
    if (board.error) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
    return (
      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5" aria-busy="true">
        {TASK_STATUSES.map((s) => (
          <Skeleton key={s} className="h-64 w-full" />
        ))}
      </div>
    );
  }

  const dragging = dragId ? TASK_STATUSES.flatMap((s) => cols[s]).find((x) => x.id === dragId) : undefined;

  return (
    <div>
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      {canMove ? <p className="mb-2 text-xs text-muted-foreground">{t('tasks.board.hint')}</p> : null}
      <div className="grid gap-3 overflow-x-auto pb-2 md:grid-cols-3 xl:grid-cols-5">
        {TASK_STATUSES.map((s) => {
          const list = cols[s];
          const isOver = over?.status === s && dragging;
          return (
            <section
              key={s}
              aria-labelledby={`col-${s}`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const idx = indexAt(s, e.clientY);
                if (over?.status !== s || over.index !== idx) setOver({ status: s, index: idx });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o?.status === s ? null : o));
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging) moveTask(dragging, s, indexAt(s, e.clientY));
                setDragId(null);
                setOver(null);
              }}
              className={cn('flex min-h-[12rem] min-w-[15rem] flex-col rounded-xl border bg-surface-sunken/60 p-2 transition-colors', isOver ? 'border-brand-primary bg-brand-tint/40' : 'border-border')}
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <h3 id={`col-${s}`} className="text-sm font-bold">
                  {statusLabel(s)} <span className="tabular font-normal text-muted-foreground">{board.data?.totals[s] ?? list.length}</span>
                </h3>
                {canCreate ? (
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onCreate(s)} aria-label={t('tasks.board.addTo', { status: statusLabel(s) })}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              <ul ref={(el) => void (refs.current[s] = el)} className="flex flex-1 flex-col gap-2" aria-label={statusLabel(s)}>
                {list.map((task, i) => (
                  <Fragment key={task.id}>
                    {/* `over.index` counts the cards WITHOUT the dragged one, so count the same way here */}
                    {isOver && over!.index === list.slice(0, i).filter((x) => x.id !== dragId).length && dragging?.id !== task.id ? <li aria-hidden="true" className="h-1 rounded bg-brand-primary" /> : null}
                    <TaskCard
                      task={task}
                      today={today}
                      index={i}
                      column={list}
                      canMove={canMove}
                      dragging={dragId === task.id}
                      onOpen={() => onOpen(task.id)}
                                onMove={(to, idx) => moveTask(task, to, idx, true)}
                      onDragStart={() => setDragId(task.id)}
                      onDragEnd={() => (setDragId(null), setOver(null))}
                    />
                  </Fragment>
                ))}
                {isOver && over!.index >= list.filter((x) => x.id !== dragId).length ? <li aria-hidden="true" className="h-1 rounded bg-brand-primary" /> : null}
                {list.length === 0 ? <li className="rounded-lg border border-dashed border-border-strong p-3 text-center text-xs text-muted-foreground">{t('tasks.board.emptyColumn')}</li> : null}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ list
function TaskList({ filters, onOpen, onCreate, fixedProject }: { filters: TaskFilters; onOpen: (id: string) => void; onCreate: () => void; fixedProject: boolean }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const statusLabel = useStatusLabel('task');
  const priorityLabel = usePriorityLabel();
  const canCreate = useCan('task:create');
  const ls = useListState({ status: '', due: '' });
  const params = {
    ...ls.params,
    q: filters.q || ls.params.q,
    projectId: filters.projectId,
    assigneeId: filters.assigneeId && filters.assigneeId !== 'unassigned' ? filters.assigneeId : '',
    unassigned: filters.assigneeId === 'unassigned',
    priority: filters.priority,
    sort: ls.params.sort ?? 'dueDate:asc',
  };
  const list = useList<TaskRow>('tasks', '/work/tasks', params);
  const today = todayIn();

  const cols: Column<TaskRow>[] = [
    {
      key: 'title',
      header: t('tasks.cols.title'),
      sortable: true,
      cell: (r) => (
        <button type="button" onClick={() => onOpen(r.id)} className="text-left font-semibold hover:text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {r.title}
        </button>
      ),
    },
    ...(fixedProject ? [] : [{ key: 'project', header: t('tasks.cols.project'), hideBelow: 'md' as const, cell: (r: TaskRow) => (r.project ? <span className="text-muted-foreground">{r.project.code}</span> : '-') }]),
    { key: 'status', header: t('tasks.cols.status'), cell: (r) => <StatusBadge status={r.status} label={statusLabel(r.status)} /> },
    { key: 'priority', header: t('tasks.cols.priority'), sortable: true, hideBelow: 'sm', cell: (r) => <Badge tone={priorityTone(r.priority)}>{priorityLabel(r.priority)}</Badge> },
    {
      key: 'assignee',
      header: t('tasks.cols.assignee'),
      hideBelow: 'md',
      cell: (r) =>
        r.assignee ? (
          <span className="inline-flex items-center gap-1.5">
            <Avatar person={r.assignee} />
            {r.assignee.name}
          </span>
        ) : (
          <span className="text-muted-foreground">{t('common.unassigned')}</span>
        ),
    },
    {
      key: 'dueDate',
      header: t('tasks.cols.dueDate'),
      sortable: true,
      cell: (r) => (r.dueDate ? <span className={isOverdue(r, today) ? 'font-semibold text-danger' : ''}>{isOverdue(r, today) ? <span className="sr-only">{t('tasks.overdue')}: </span> : null}{formatDate(r.dueDate, locale)}</span> : <span className="text-muted-foreground">-</span>),
    },
  ];

  return (
    <DataTable
      caption={t('tasks.title')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(r) => r.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      sort={ls.sort ?? { key: 'dueDate', dir: 'asc' }}
      onSort={ls.toggleSort}
      emptyTitle={t('tasks.empty')}
      emptyBody={t('tasks.emptyBody')}
      emptyAction={canCreate ? <Button size="sm" onClick={onCreate}>{t('tasks.new')}</Button> : undefined}
      toolbar={
        <>
          <Select aria-label={t('tasks.cols.status')} className="h-9 w-auto" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
            <option value="">{t('tasks.filters.allStatuses')}</option>
            <option value="BACKLOG,TODO,IN_PROGRESS,REVIEW">{t('tasks.filters.open')}</option>
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('tasks.cols.dueDate')} className="h-9 w-auto" value={ls.filters.due} onChange={(e) => ls.setFilters({ due: e.target.value })}>
            <option value="">{t('tasks.filters.anyDue')}</option>
            <option value="overdue">{t('tasks.filters.overdue')}</option>
            <option value="today">{t('tasks.filters.today')}</option>
            <option value="week">{t('tasks.filters.week')}</option>
            <option value="none">{t('tasks.filters.noDue')}</option>
          </Select>
        </>
      }
    />
  );
}

// ------------------------------------------------------------------------------------------------ workspace
/** Filters + list/board + detail sheet. With `projectId` it is scoped to one project (used by the project detail tab). */
export function TasksWorkspace({ projectId, initialView = 'board' }: { projectId?: string; initialView?: 'board' | 'list' }) {
  const t = useTranslations('bo.work');
  const canCreate = useCan('task:create');
  const [view, setView] = useState<'board' | 'list'>(initialView);
  const [filters, setFilters] = useState<TaskFilters>({ projectId: projectId ?? '', assigneeId: '', priority: '', q: '' });
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ status?: TaskStatus } | null>(null);
  const priorityLabel = usePriorityLabel();
  const { data: me } = useSession();

  useEffect(() => {
    const id = setTimeout(() => setFilters((f) => ({ ...f, q: search.trim() })), 300);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => setFilters((f) => ({ ...f, projectId: projectId ?? f.projectId })), [projectId]);

  const set = (patch: Partial<TaskFilters>) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('tasks.search')} aria-label={t('tasks.search')} className="h-9 w-full sm:w-60" />
        {!projectId ? <ProjectSelect value={filters.projectId} onChange={(v) => set({ projectId: v })} emptyLabel={t('tasks.filters.allProjects')} ariaLabel={t('tasks.cols.project')} className="h-9 w-auto max-w-[14rem]" /> : null}
        <PersonSelect
          value={filters.assigneeId}
          onChange={(v) => set({ assigneeId: v })}
          emptyLabel={t('tasks.filters.everyone')}
          ariaLabel={t('tasks.cols.assignee')}
          className="h-9 w-auto max-w-[12rem]"
        />
        <Select aria-label={t('tasks.cols.priority')} className="h-9 w-auto" value={filters.priority} onChange={(e) => set({ priority: e.target.value })}>
          <option value="">{t('tasks.filters.anyPriority')}</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {priorityLabel(p)}
            </option>
          ))}
        </Select>
        <Button size="sm" variant={filters.assigneeId === 'me' ? 'primary' : 'outline'} aria-pressed={filters.assigneeId === 'me'} onClick={() => set({ assigneeId: filters.assigneeId === 'me' ? '' : 'me' })}>
          {t('tasks.filters.myTasks')}
        </Button>
        <Button size="sm" variant={filters.assigneeId === 'unassigned' ? 'primary' : 'outline'} aria-pressed={filters.assigneeId === 'unassigned'} onClick={() => set({ assigneeId: filters.assigneeId === 'unassigned' ? '' : 'unassigned' })}>
          {t('tasks.filters.unassigned')}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <div role="group" aria-label={t('tasks.view.label')} className="inline-flex rounded-lg border border-border bg-surface-sunken p-0.5">
            {(['board', 'list'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn('rounded-md px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', view === v ? 'bg-surface shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                {t(`tasks.view.${v}`)}
              </button>
            ))}
          </div>
          {canCreate ? (
            <Button size="sm" onClick={() => setCreating({})}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('tasks.new')}
            </Button>
          ) : null}
        </div>
      </div>

      {view === 'board' ? <TaskBoard filters={filters} onOpen={setOpenId} onCreate={(status) => setCreating({ status })} /> : <TaskList filters={filters} onOpen={setOpenId} onCreate={() => setCreating({})} fixedProject={!!projectId} />}

      <TaskSheet open={openId !== null} taskId={openId} onClose={() => setOpenId(null)} />
      <TaskSheet open={creating !== null} taskId={null} onClose={() => setCreating(null)} defaults={{ projectId: projectId ?? (filters.projectId || undefined), status: creating?.status, assigneeId: filters.assigneeId === 'me' ? me?.id : filters.assigneeId && filters.assigneeId !== 'unassigned' ? filters.assigneeId : undefined }} />
    </div>
  );
}

export function TasksView() {
  const t = useTranslations('bo.work');
  return (
    <>
      <PageHeader title={t('tasks.title')} subtitle={t('tasks.subtitle')} />
      <TasksWorkspace />
    </>
  );
}

