'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronLeft, ChevronRight, Play, Plus, Square, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { boKey, DataTable, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Avatar, fieldErrors, nz, ProjectSelect, useDuration, useProjectOptions, useStatusLabel, type TimeEntryRow } from './work-common';
import { addDays, clock, isDateString, parseDuration, todayIn, weekStartOf } from './work-dates';

interface WeekData {
  weekStart: string;
  weekEnd: string;
  days: string[];
  entries: TimeEntryRow[];
  totalMinutes: number;
  billableMinutes: number;
  statusCounts: Record<string, number>;
  submittable: number;
  timer: TimeEntryRow | null;
}
interface TimerData {
  timer: TimeEntryRow | null;
  now: string;
}
interface Row {
  key: string;
  projectId: string | null;
  taskId: string | null;
  project: TimeEntryRow['project'];
  task: TimeEntryRow['task'];
}

const EDITABLE = ['DRAFT', 'REJECTED'];
const RES = ['time', 'projects', 'tasks'];

/** Tasks of a project that are still open (for pickers). */
function useTaskOptions(projectId: string) {
  return useQuery({
    queryKey: boKey('tasks', 'options', projectId),
    queryFn: () => api<{ items: { id: string; title: string }[] }>(`/work/tasks?projectId=${projectId}&pageSize=100&status=BACKLOG,TODO,IN_PROGRESS,REVIEW&sort=title:asc`),
    enabled: !!projectId,
    staleTime: 30_000,
  });
}

function TaskSelect({ projectId, value, onChange, id, current, ...aria }: { projectId: string; value: string; onChange: (v: string) => void; id?: string; current?: { id: string; title: string } | null; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  const t = useTranslations('bo.work');
  const tasks = useTaskOptions(projectId);
  const items = tasks.data?.items ?? [];
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={!projectId} {...aria}>
      <option value="">{t('time.noTask')}</option>
      {items.map((x) => (
        <option key={x.id} value={x.id}>
          {x.title}
        </option>
      ))}
      {/* the entry's own task may be done (or beyond the first page): keep it selectable so the picker does not show "no task" */}
      {current && !items.some((x) => x.id === current.id) ? <option value={current.id}>{current.title}</option> : null}
    </Select>
  );
}

// ------------------------------------------------------------------------------------------------ entry form
function EntrySheet({ open, onClose, entry, defaults }: { open: boolean; onClose: () => void; entry?: TimeEntryRow | null; defaults?: { workDate?: string; projectId?: string; taskId?: string } }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!entry;
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});

  const schema = useMemo(() => {
    const req = tc('errors.required');
    return z.object({
      workDate: z.string().refine(isDateString, tc('errors.invalidDate')),
      projectId: z.string(),
      taskId: z.string(),
      duration: z.string().trim().min(1, req).refine((v) => { const m = parseDuration(v); return m !== null && m >= 1 && m <= 1440; }, t('time.form.errors.duration')),
      description: z.string().trim().max(1000),
      isBillable: z.boolean(),
    });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({
    workDate: entry?.workDate ?? defaults?.workDate ?? todayIn(),
    projectId: entry?.projectId ?? defaults?.projectId ?? '',
    taskId: entry?.taskId ?? defaults?.taskId ?? '',
    duration: entry ? clock(entry.durationMinutes) : '',
    description: entry?.description ?? '',
    isBillable: entry ? entry.isBillable : true,
  });
  const { register, handleSubmit, reset, watch, setValue, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
      setServerErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.id]);
  const projectId = watch('projectId');

  const save = useApiMutation<Record<string, unknown>>({
    resource: RES,
    silentError: true,
    mutationFn: (body) => (editing ? api(`/work/time-entries/${entry!.id}`, { method: 'PATCH', body }) : api('/work/time-entries', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: onClose,
  });
  const confirm = useConfirm();
  const remove = useApiMutation<void>({ resource: RES, mutationFn: () => api(`/work/time-entries/${entry!.id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: onClose });
  const locked = !!entry && !EDITABLE.includes(entry.status);
  const submit = handleSubmit((v) => {
    setServerError(null);
    setServerErrors({});
    const body: Record<string, unknown> = { workDate: v.workDate, durationMinutes: parseDuration(v.duration), projectId: nz(v.projectId), taskId: nz(v.taskId), description: nz(v.description), isBillable: v.isBillable };
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        setServerErrors(fe);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message ?? serverErrors[k === 'duration' ? 'durationMinutes' : k];

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={editing ? t('time.form.editTitle') : t('time.form.createTitle')}
      footer={
        <>
          {editing && !locked ? (
            <Button type="button" variant="ghost" size="sm" className="mr-auto text-danger" onClick={async () => { if (await confirm({ danger: true })) remove.mutate(); }}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {tc('actions.delete')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="entry-form" size="sm" disabled={save.isPending || locked}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="entry-form" onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="ef-date" label={t('time.form.date')} required error={err('workDate')}>
          {(a) => <Input {...a} {...register('workDate')} type="date" />}
        </Field>
        <Field id="ef-project" label={t('time.form.project')} error={err('projectId')}>
          {(a) => (
            <ProjectSelect
              {...a}
              value={projectId}
              onChange={(v) => {
                setValue('projectId', v, { shouldDirty: true });
                setValue('taskId', '');
              }}
            />
          )}
        </Field>
        <Field id="ef-task" label={t('time.form.task')} error={err('taskId')}>
          {(a) => <TaskSelect {...a} projectId={projectId} value={watch('taskId')} current={entry && entry.projectId === projectId ? entry.task : null} onChange={(v) => setValue('taskId', v, { shouldDirty: true })} />}
        </Field>
        <Field id="ef-duration" label={t('time.form.duration')} hint={t('time.form.durationHint')} required error={err('duration')}>
          {(a) => <Input {...a} {...register('duration')} placeholder="1:30" autoComplete="off" />}
        </Field>
        <Field id="ef-desc" label={t('time.form.description')} error={err('description')}>
          {(a) => <Textarea {...a} {...register('description')} className="min-h-[80px]" />}
        </Field>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" {...register('isBillable')} />
          {t('time.form.billable')}
        </label>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ timer
function TimerCard() {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const duration = useDuration();
  const canStart = useCan('timesheet:create');
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const q = useQuery({ queryKey: boKey('time', 'timer'), queryFn: () => api<TimerData>('/work/timer'), refetchInterval: 60_000 });
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [desc, setDesc] = useState('');
  const [skew, setSkew] = useState(0);
  const [tick, setTick] = useState(0);
  const timer = q.data?.timer ?? null;

  useEffect(() => {
    if (q.data) setSkew(Date.parse(q.data.now) - Date.now());
  }, [q.data]);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [timer]);

  const start = useApiMutation<void>({
    resource: RES,
    silentError: true,
    mutationFn: () => api('/work/timer/start', { method: 'POST', body: { projectId: projectId || null, taskId: taskId || null, description: desc.trim() || null } }),
    onSuccess: () => setDesc(''),
  });
  const stop = useApiMutation<void>({ resource: RES, mutationFn: () => api('/work/timer/stop', { method: 'POST' }), successMessage: t('time.timer.saved') });
  const discard = useApiMutation<void>({ resource: RES, mutationFn: () => api('/work/timer', { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const elapsedSec = timer?.startedAt ? Math.max(0, Math.floor((Date.now() + skew - Date.parse(timer.startedAt)) / 1000)) : 0;
  void tick;
  const hh = String(Math.floor(elapsedSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((elapsedSec % 3600) / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{t('time.timer.title')}</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2">
        {q.isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : timer ? (
          <div className="flex flex-wrap items-center gap-4">
            <p className="font-display text-3xl font-extrabold tabular-nums" role="timer" aria-label={t('time.timer.running')}>
              {hh}:{mm}:{ss}
            </p>
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-semibold">{timer.project ? `${timer.project.code} - ${timer.project.name}` : t('common.noProject')}</p>
              <p className="truncate text-muted-foreground">{[timer.task?.title, timer.description].filter(Boolean).join(' - ') || t('time.timer.noDescription')}</p>
              <p className="text-xs text-muted-foreground">{t('time.timer.roundNote', { min: duration(1) })}</p>
            </div>
            <Button size="sm" variant="accent" onClick={() => stop.mutate()} disabled={stop.isPending}>
              <Square className="h-4 w-4" aria-hidden="true" />
              {t('time.timer.stop')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => discard.mutate()} disabled={discard.isPending}>
              {t('time.timer.discard')}
            </Button>
          </div>
        ) : canStart ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              start.mutate(undefined, { onError: (er) => toast.error(errorMessage(er)) });
            }}
          >
            <div className="w-full sm:w-56">
              <label htmlFor="tm-project" className="mb-1 block text-xs font-medium text-muted-foreground">{t('time.form.project')}</label>
              <ProjectSelect id="tm-project" value={projectId} onChange={(v) => (setProjectId(v), setTaskId(''))} className="h-10" />
            </div>
            <div className="w-full sm:w-56">
              <label htmlFor="tm-task" className="mb-1 block text-xs font-medium text-muted-foreground">{t('time.form.task')}</label>
              <TaskSelect id="tm-task" projectId={projectId} value={taskId} onChange={setTaskId} />
            </div>
            <div className="min-w-[12rem] flex-1">
              <label htmlFor="tm-desc" className="mb-1 block text-xs font-medium text-muted-foreground">{t('time.form.description')}</label>
              <Input id="tm-desc" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={1000} />
            </div>
            <Button type="submit" size="md" disabled={start.isPending}>
              <Play className="h-4 w-4" aria-hidden="true" />
              {t('time.timer.start')}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">{t('time.timer.none')}</p>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ weekly grid
function CellInput({ entry, date, row, locked, onCommit, label }: { entry?: TimeEntryRow; date: string; row: Row; locked: boolean; onCommit: (minutes: number | null) => void; label: string }) {
  const t = useTranslations('bo.work');
  const shown = entry ? clock(entry.durationMinutes) : '';
  const [value, setValue] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => setValue(shown), [shown]);
  void date;
  void row;
  if (locked) {
    return (
      <span className="tabular block px-2 py-2 text-center text-sm text-muted-foreground" title={entry ? t(`status.time.${entry.status}` as 'status.time.DRAFT') : undefined}>
        {shown || '-'}
      </span>
    );
  }
  const commit = () => {
    const v = value.trim();
    if (v === shown) return setBad(false);
    if (!v) return (setBad(false), onCommit(null));
    const m = parseDuration(v);
    if (m === null || m < 1 || m > 1440) return setBad(true);
    setBad(false);
    onCommit(m);
  };
  return (
    <input
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        if (e.key === 'Escape') (setValue(shown), setBad(false));
      }}
      inputMode="text"
      aria-label={label}
      aria-invalid={bad}
      placeholder="0:00"
      className={cn('tabular h-9 w-full rounded-md border bg-surface px-1 text-center text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', bad ? 'border-danger' : 'border-transparent hover:border-border-strong')}
    />
  );
}

function WeekGrid() {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const statusLabel = useStatusLabel('time');
  const duration = useDuration();
  const canCreate = useCan('timesheet:create');
  const canUpdate = useCan('timesheet:update');
  const today = todayIn();
  const [weekStart, setWeekStart] = useState(weekStartOf(today));
  const [extra, setExtra] = useState<{ projectId: string; taskId: string }[]>([]);
  const [addProject, setAddProject] = useState('');
  const [addTask, setAddTask] = useState('');
  const [sheet, setSheet] = useState<{ entry?: TimeEntryRow | null; defaults?: { workDate?: string; projectId?: string; taskId?: string } } | null>(null);
  const projects = useProjectOptions();
  // No placeholderData: while another week loads, the previous week's entries must not sit under the new week's header.
  const week = useQuery({ queryKey: boKey('time', 'week', weekStart), queryFn: () => api<WeekData>(`/work/timesheets/week?weekStart=${weekStart}`) });
  // Bumped when a cell save fails so every cell drops what was typed and shows the stored value again.
  const [rev, setRev] = useState(0);

  const save = useApiMutation<{ id?: string; body?: Record<string, unknown>; del?: boolean }>({
    resource: RES,
    mutationFn: ({ id, body, del }) => (del ? api(`/work/time-entries/${id}`, { method: 'DELETE' }) : id ? api(`/work/time-entries/${id}`, { method: 'PATCH', body }) : api('/work/time-entries', { method: 'POST', body })),
  });
  const submit = useApiMutation<void>({
    resource: RES,
    mutationFn: () => api('/work/time-entries/submit', { method: 'POST', body: { from: weekStart, to: addDays(weekStart, 6) } }),
    successMessage: t('time.week.submitted'),
  });

  const data = week.data;
  const rows = useMemo<Row[]>(() => {
    const map = new Map<string, Row>();
    for (const e of data?.entries ?? []) {
      const key = `${e.projectId ?? ''}|${e.taskId ?? ''}`;
      if (!map.has(key)) map.set(key, { key, projectId: e.projectId, taskId: e.taskId, project: e.project, task: e.task });
    }
    for (const x of extra) {
      const key = `${x.projectId}|${x.taskId}`;
      if (!map.has(key)) {
        const p = (projects.data?.items ?? []).find((pp) => pp.id === x.projectId);
        map.set(key, { key, projectId: x.projectId || null, taskId: x.taskId || null, project: p ? { id: p.id, code: p.code, name: p.name, color: p.color, billingType: p.billingType } : null, task: x.taskId ? { id: x.taskId, title: '' } : null });
      }
    }
    return [...map.values()];
  }, [data, extra, projects.data]);

  if (week.error && !data) return <ErrorState error={week.error} onRetry={() => void week.refetch()} />;
  const days = data?.days ?? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const entriesAt = (r: Row, d: string) => (data?.entries ?? []).filter((e) => (e.projectId ?? '') === (r.projectId ?? '') && (e.taskId ?? '') === (r.taskId ?? '') && e.workDate === d);
  const dayTotal = (d: string) => (data?.entries ?? []).filter((e) => e.workDate === d).reduce((s, e) => s + e.durationMinutes, 0);

  const commit = (r: Row, d: string, existing: TimeEntryRow | undefined, minutes: number | null) => {
    const failed = { onError: () => setRev((n) => n + 1) };
    if (existing && minutes === null) return save.mutate({ id: existing.id, del: true }, failed);
    if (existing && minutes !== null) return save.mutate({ id: existing.id, body: { durationMinutes: minutes } }, failed);
    if (minutes !== null) save.mutate({ body: { workDate: d, durationMinutes: minutes, projectId: r.projectId, taskId: r.taskId } }, failed);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setWeekStart(addDays(weekStart, -7))} aria-label={t('time.week.prev')}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button size="sm" variant="outline" onClick={() => setWeekStart(addDays(weekStart, 7))} aria-label={t('time.week.next')}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button size="sm" variant="outline" onClick={() => setWeekStart(weekStartOf(today))}>
          {t('time.week.thisWeek')}
        </Button>
        <h2 className="font-display text-base font-bold" aria-live="polite">
          {formatDate(weekStart, locale, { day: '2-digit', month: 'short' })} - {formatDate(addDays(weekStart, 6), locale, { day: '2-digit', month: 'short', year: 'numeric' })}
        </h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {data ? <span className="text-sm text-muted-foreground">{t('time.week.total', { total: duration(data.totalMinutes), billable: duration(data.billableMinutes) })}</span> : null}
          {canCreate ? (
            <Button size="sm" variant="outline" onClick={() => setSheet({ entry: null })}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('time.week.addEntry')}
            </Button>
          ) : null}
          {canCreate && data && data.submittable > 0 ? (
            <Button size="sm" onClick={async () => { if (await confirm({ title: t('time.week.submitTitle'), body: t('time.week.submitBody', { count: data.submittable }), confirmLabel: t('time.week.submit') })) submit.mutate(); }} disabled={submit.isPending}>
              {t('time.week.submit')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <caption className="sr-only">{t('time.week.caption')}</caption>
          <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('time.week.row')}</th>
              {days.map((d) => (
                <th key={d} scope="col" className={cn('w-20 px-1 py-2.5 text-center font-semibold', d === today ? 'text-brand-primary' : '')}>
                  <span className="block">{formatDate(d, locale, { weekday: 'short' })}</span>
                  <span className="block font-normal normal-case">{formatDate(d, locale, { day: '2-digit', month: 'short' })}</span>
                </th>
              ))}
              <th scope="col" className="w-20 px-2 py-2.5 text-right font-semibold">{t('time.week.rowTotal')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {week.isLoading ? (
              <tr>
                <td colSpan={9} className="p-4"><Skeleton className="h-8 w-full" /></td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">{t('time.week.empty')}</td>
              </tr>
            ) : (
              rows.map((r) => {
                const rowTotal = days.reduce((s, d) => s + entriesAt(r, d).reduce((x, e) => x + e.durationMinutes, 0), 0);
                const label = r.project ? `${r.project.code}${r.task?.title ? ` / ${r.task.title}` : ''}` : (r.task?.title ?? t('common.noProject'));
                return (
                  <tr key={r.key}>
                    <th scope="row" className="px-3 py-1.5 text-left font-medium">
                      <span className="block max-w-[16rem] truncate">{label}</span>
                      {r.project ? <span className="block max-w-[16rem] truncate text-xs font-normal text-muted-foreground">{r.project.name}</span> : null}
                    </th>
                    {days.map((d) => {
                      const es = entriesAt(r, d);
                      const total = es.reduce((s, e) => s + e.durationMinutes, 0);
                      if (es.length > 1) {
                        return (
                          <td key={d} className="px-1 py-1 text-center">
                            <button type="button" onClick={() => setSheet({ entry: es.find((e) => EDITABLE.includes(e.status)) ?? es[0], defaults: undefined })} className="tabular h-9 w-full rounded-md border border-dashed border-border-strong text-sm hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${label} ${d}: ${t('time.week.multiple', { count: es.length })}`}>
                              {clock(total)}
                            </button>
                          </td>
                        );
                      }
                      const e = es[0];
                      const locked = (e ? !EDITABLE.includes(e.status) : false) || e?.running === true || (e ? !canUpdate : !canCreate);
                      return (
                        <td key={`${d}:${rev}`} className={cn('px-1 py-1', d === today ? 'bg-brand-tint/30' : '')}>
                          <CellInput entry={e} date={d} row={r} locked={locked} label={`${label} - ${formatDate(d, locale, { weekday: 'long', day: 'numeric', month: 'long' })}`} onCommit={(m) => commit(r, d, e, m)} />
                          {e && e.status === 'REJECTED' ? <span className="block text-center text-[10px] font-semibold text-danger">{statusLabel('REJECTED')}</span> : null}
                        </td>
                      );
                    })}
                    <td className="tabular px-2 py-1.5 text-right font-semibold">{clock(rowTotal)}</td>
                  </tr>
                );
              })
            )}
          </tbody>
          <tfoot className="bg-surface-sunken/60">
            <tr>
              <th scope="row" className="px-3 py-2 text-left text-xs uppercase tracking-wide text-muted-foreground">{t('time.week.dayTotal')}</th>
              {days.map((d) => (
                <td key={d} className="tabular px-1 py-2 text-center font-semibold">{clock(dayTotal(d))}</td>
              ))}
              <td className="tabular px-2 py-2 text-right font-bold">{clock(data?.totalMinutes ?? 0)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {data && Object.keys(data.statusCounts).length ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {Object.entries(data.statusCounts).map(([s, n]) => (
            <span key={s} className="inline-flex items-center gap-1"><StatusBadge status={s} label={statusLabel(s)} /> <span className="tabular">{n}</span></span>
          ))}
        </p>
      ) : null}

      {canCreate ? (
        <form
          className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-border-strong p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!addProject) return;
            setExtra((x) => [...x, { projectId: addProject, taskId: addTask }]);
            setAddProject('');
            setAddTask('');
          }}
        >
          <div className="w-full sm:w-56">
            <label htmlFor="gr-project" className="mb-1 block text-xs font-medium text-muted-foreground">{t('time.form.project')}</label>
            <ProjectSelect id="gr-project" value={addProject} onChange={(v) => (setAddProject(v), setAddTask(''))} className="h-10" />
          </div>
          <div className="w-full sm:w-56">
            <label htmlFor="gr-task" className="mb-1 block text-xs font-medium text-muted-foreground">{t('time.form.task')}</label>
            <TaskSelect id="gr-task" projectId={addProject} value={addTask} onChange={setAddTask} />
          </div>
          <Button type="submit" size="md" variant="outline" disabled={!addProject}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('time.week.addRow')}
          </Button>
        </form>
      ) : null}

      <EntrySheet open={sheet !== null} onClose={() => setSheet(null)} entry={sheet?.entry} defaults={sheet?.defaults} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ approvals
function Approvals() {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const duration = useDuration();
  const ls = useListState({ status: 'SUBMITTED' });
  const list = useList<TimeEntryRow>('time', '/work/time-entries', ls.params);
  const act = useApiMutation<{ ids: string[]; action: 'approve' | 'reject' }, { approved?: number; rejected?: number }>({
    resource: RES,
    mutationFn: ({ ids, action }) => api(`/work/time-entries/${action}`, { method: 'POST', body: { ids } }),
    successMessage: (r) => t('time.approvals.done', { count: r.approved ?? r.rejected ?? 0 }),
  });
  const rows = list.data?.items ?? [];
  const cols: Column<TimeEntryRow>[] = [
    { key: 'user', header: t('time.cols.person'), cell: (e) => <span className="inline-flex items-center gap-1.5"><Avatar person={e.user} />{e.user?.name}</span> },
    { key: 'date', header: t('time.cols.date'), cell: (e) => formatDate(e.workDate, locale) },
    { key: 'project', header: t('time.cols.project'), hideBelow: 'md', cell: (e) => (e.project ? `${e.project.code}${e.task ? ` / ${e.task.title}` : ''}` : '-') },
    { key: 'desc', header: t('time.cols.description'), hideBelow: 'lg', cell: (e) => <span className="line-clamp-1 text-muted-foreground">{e.description}</span> },
    { key: 'duration', header: t('time.cols.duration'), align: 'right', cell: (e) => <span className="tabular">{duration(e.durationMinutes)}</span> },
    { key: 'billable', header: t('time.cols.billable'), hideBelow: 'sm', cell: (e) => (e.isBillable ? t('common.yes') : t('common.no')) },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (e) =>
        e.status === 'SUBMITTED' ? (
          <span className="inline-flex gap-1">
            <Button size="sm" variant="outline" onClick={() => act.mutate({ ids: [e.id], action: 'approve' })} disabled={act.isPending}>{t('time.approvals.approve')}</Button>
            <Button size="sm" variant="ghost" className="text-danger" onClick={() => act.mutate({ ids: [e.id], action: 'reject' })} disabled={act.isPending}>{t('time.approvals.reject')}</Button>
          </span>
        ) : null,
    },
  ];
  return (
    <DataTable
      caption={t('time.approvals.title')}
      columns={cols}
      data={list.data}
      loading={list.isLoading}
      fetching={list.isFetching}
      error={list.error}
      onRetry={() => void list.refetch()}
      rowKey={(e) => e.id}
      onPage={ls.setPage}
      onPageSize={ls.setPageSize}
      emptyTitle={t('time.approvals.empty')}
      emptyBody={t('time.approvals.emptyBody')}
      toolbar={
        rows.length > 1 ? (
          <Button size="sm" onClick={() => act.mutate({ ids: rows.filter((r) => r.status === 'SUBMITTED').map((r) => r.id), action: 'approve' })} disabled={act.isPending}>
            {t('time.approvals.approveAll', { count: rows.length })}
          </Button>
        ) : undefined
      }
    />
  );
}

// ------------------------------------------------------------------------------------------------ billing
interface Unbilled {
  projectId: string;
  currencyCode: string;
  entryCount: number;
  minutes: number;
  estimatedAmount: string;
  missingRateCount: number;
  pendingApprovalMinutes: number;
}

function Billing() {
  const t = useTranslations('bo.work');
  const duration = useDuration();
  const confirm = useConfirm();
  const router = useRouter();
  const canSeeInvoice = useCan('invoice:read');
  const projects = useProjectOptions();
  const billable = (projects.data?.items ?? []).filter((p) => p.billingType === 'TIME_AND_MATERIAL');
  const [projectId, setProjectId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [created, setCreated] = useState<{ id: string; number: string } | null>(null);
  const qs = new URLSearchParams();
  if (from && isDateString(from)) qs.set('from', from);
  if (to && isDateString(to)) qs.set('to', to);
  const pre = useQuery({ queryKey: boKey('time', 'unbilled', projectId, from, to), queryFn: () => api<Unbilled>(`/work/projects/${projectId}/unbilled${qs.size ? `?${qs}` : ''}`), enabled: !!projectId });
  const bill = useApiMutation<void, { id: string; number: string }>({
    resource: [...RES, 'invoices'],
    mutationFn: () => api(`/work/projects/${projectId}/bill-time`, { method: 'POST', body: { from: from || undefined, to: to || undefined } }),
    successMessage: t('time.billing.created'),
    onSuccess: (inv) => setCreated(inv),
  });
  const p = pre.data;

  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-muted-foreground">{t('time.billing.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <label htmlFor="bl-project" className="mb-1.5 block text-sm font-medium">{t('time.billing.project')}</label>
          <ProjectSelect id="bl-project" value={projectId} onChange={(v) => (setProjectId(v), setCreated(null))} emptyLabel={t('time.billing.pick')} />
          {projects.data && billable.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{t('time.billing.noBillable')}</p> : null}
        </div>
        <div>
          <label htmlFor="bl-from" className="mb-1.5 block text-sm font-medium">{t('time.billing.from')}</label>
          <Input id="bl-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label htmlFor="bl-to" className="mb-1.5 block text-sm font-medium">{t('time.billing.to')}</label>
          <Input id="bl-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      <div aria-live="polite">
        {pre.isLoading && projectId ? <Skeleton className="h-24 w-full" /> : null}
        {pre.error ? <ErrorState error={pre.error} onRetry={() => void pre.refetch()} /> : null}
        {p ? (
          <Card>
            <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
              <div>
                <p className="text-xs text-muted-foreground">{t('time.billing.entries')}</p>
                <p className="tabular text-xl font-bold">{p.entryCount}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t('time.billing.hours')}</p>
                <p className="tabular text-xl font-bold">{duration(p.minutes)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t('time.billing.amount')}</p>
                <p className="tabular text-xl font-bold">{formatMoney(p.estimatedAmount, p.currencyCode)}</p>
              </div>
              {p.pendingApprovalMinutes > 0 ? <p className="text-xs text-muted-foreground sm:col-span-3">{t('time.billing.pending', { duration: duration(p.pendingApprovalMinutes) })}</p> : null}
              {p.missingRateCount > 0 ? <p role="alert" className="text-xs font-medium text-danger sm:col-span-3">{t('time.billing.missingRate', { count: p.missingRateCount })}</p> : null}
            </CardContent>
          </Card>
        ) : null}
        {created ? (
          <p role="status" className="mt-3 rounded-lg border border-success/40 bg-success-soft p-3 text-sm">
            {t('time.billing.done', { number: created.number })}{' '}
            {canSeeInvoice ? <Link href={`/app/sales/invoices/${created.id}`} className="font-semibold underline">{t('time.billing.open')}</Link> : null}
          </p>
        ) : null}
      </div>
      <Button
        disabled={!p || p.entryCount === 0 || bill.isPending}
        onClick={async () => {
          if (!p) return;
          if (await confirm({ title: t('time.billing.confirmTitle'), body: t('time.billing.confirmBody', { entries: p.entryCount, amount: formatMoney(p.estimatedAmount, p.currencyCode) }), confirmLabel: t('time.billing.create') })) {
            bill.mutate(undefined, { onSuccess: (inv) => { if (canSeeInvoice) router.push(`/app/sales/invoices/${inv.id}`); } });
          }
        }}
      >
        {t('time.billing.create')}
      </Button>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ page
export function TimesheetsView() {
  const t = useTranslations('bo.work');
  const canApprove = useCan('timesheet:approve');
  const canBillTime = useCan('timesheet:bill');
  const canCreateInvoice = useCan('invoice:create');
  const canBill = canBillTime && canCreateInvoice;
  const [tab, setTab] = useState('week');
  return (
    <>
      <PageHeader title={t('time.title')} subtitle={t('time.subtitle')} />
      <div className="space-y-4">
        <TimerCard />
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="week">{t('time.tabs.week')}</TabsTrigger>
            {canApprove ? <TabsTrigger value="approvals">{t('time.tabs.approvals')}</TabsTrigger> : null}
            {canBill ? <TabsTrigger value="billing">{t('time.tabs.billing')}</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="week">
            <WeekGrid />
          </TabsContent>
          {canApprove ? (
            <TabsContent value="approvals">
              <Approvals />
            </TabsContent>
          ) : null}
          {canBill ? (
            <TabsContent value="billing">
              <Billing />
            </TabsContent>
          ) : null}
        </Tabs>
      </div>
    </>
  );
}

/** Read-only time entries table used by the project detail "Time" tab. */
export function ProjectTimeTable({ projectId }: { projectId: string }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const duration = useDuration();
  const statusLabel = useStatusLabel('time');
  const ls = useListState({});
  const list = useList<TimeEntryRow>('time', '/work/time-entries', { ...ls.params, projectId });
  const cols: Column<TimeEntryRow>[] = [
    { key: 'date', header: t('time.cols.date'), cell: (e) => formatDate(e.workDate, locale) },
    { key: 'user', header: t('time.cols.person'), cell: (e) => <span className="inline-flex items-center gap-1.5"><Avatar person={e.user} />{e.user?.name}</span> },
    { key: 'task', header: t('time.cols.task'), hideBelow: 'md', cell: (e) => e.task?.title ?? '-' },
    { key: 'desc', header: t('time.cols.description'), hideBelow: 'lg', cell: (e) => <span className="line-clamp-1 text-muted-foreground">{e.description}</span> },
    { key: 'duration', header: t('time.cols.duration'), align: 'right', cell: (e) => <span className="tabular">{duration(e.durationMinutes)}</span> },
    { key: 'status', header: t('time.cols.status'), cell: (e) => <StatusBadge status={e.status} label={statusLabel(e.status)} /> },
  ];
  return (
    <DataTable caption={t('project.tabs.time')} columns={cols} data={list.data} loading={list.isLoading} fetching={list.isFetching} error={list.error} onRetry={() => void list.refetch()} rowKey={(e) => e.id} onPage={ls.setPage} onPageSize={ls.setPageSize} emptyTitle={t('time.empty')} />
  );
}

