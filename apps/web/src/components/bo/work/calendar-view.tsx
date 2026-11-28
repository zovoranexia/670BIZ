'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CalendarCheck, ChevronLeft, ChevronRight, Flag, ListTodo, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { boKey, ErrorState, FormSheet, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { fieldErrors, nz, usePeople } from './work-common';
import { addDays, addMonths, isDateString, localToIso, monthGrid, monthStartOf, todayIn, weekStartOf } from './work-dates';

const EVENT_TYPES = ['MEETING', 'REMINDER', 'DEADLINE', 'LEAVE', 'OTHER'] as const;
type EventType = (typeof EVENT_TYPES)[number];

interface CalEvent {
  id: string;
  title: string;
  description: string | null;
  type: EventType;
  allDay: boolean;
  location: string | null;
  attendeeUserIds: string[];
  startsAt: string;
  endsAt: string;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  timezone: string;
}
interface CalTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string;
  project: { id: string; name: string; color: string | null } | null;
}
interface CalMilestone {
  id: string;
  name: string;
  status: string;
  dueDate: string;
  projectId: string;
  project: { id: string; name: string; code: string };
}
interface CalData {
  timezone: string;
  layers: { events: boolean; tasks: boolean; milestones: boolean };
  events: CalEvent[];
  tasks: CalTask[];
  milestones: CalMilestone[];
}

/** Colour comes from the event type (the calendar table has no colour column); always paired with a text label. */
const TYPE_STYLE: Record<EventType, string> = {
  MEETING: 'bg-brand-tint text-brand-primary',
  REMINDER: 'bg-info-soft text-info',
  DEADLINE: 'bg-danger-soft text-danger',
  LEAVE: 'bg-success-soft text-success',
  OTHER: 'bg-surface-sunken text-foreground',
};
const EV_FORM = 'event-form';

/**
 * The API reports a timed event's `endDate` as the day of its last instant, so an event that ends exactly at local
 * midnight (e.g. 22:00-00:00) reports the START day with endTime 00:00. The form needs the real end day, otherwise the
 * event would end before it starts and could not be saved without changing the times.
 */
function formEndDate(e: CalEvent): string {
  const zeroLength = Date.parse(e.startsAt) === Date.parse(e.endsAt);
  return !e.allDay && e.endTime === '00:00' && !zeroLength ? addDays(e.endDate, 1) : e.endDate;
}

// ------------------------------------------------------------------------------------------------ event form
function EventSheet({ open, onClose, event, date, tz, people }: { open: boolean; onClose: () => void; event: CalEvent | null; date: string; tz: string; people: { id: string; name: string }[] }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const confirm = useConfirm();
  const canDelete = useCan('calendar_event:delete');
  const editing = !!event;
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const time = /^\d{2}:\d{2}$/;

  const schema = useMemo(() => {
    const req = tc('errors.required');
    return z
      .object({
        title: z.string().trim().min(1, req).max(200),
        type: z.enum(EVENT_TYPES),
        allDay: z.boolean(),
        startDate: z.string().refine(isDateString, tc('errors.invalidDate')),
        startTime: z.string(),
        endDate: z.string().refine(isDateString, tc('errors.invalidDate')),
        endTime: z.string(),
        location: z.string().trim().max(300),
        description: z.string().trim().max(5000),
        attendees: z.array(z.string()),
      })
      .refine((v) => v.allDay || (time.test(v.startTime) && time.test(v.endTime)), { message: req, path: ['startTime'] })
      .refine((v) => (v.allDay ? v.endDate >= v.startDate : `${v.endDate}T${v.endTime}` >= `${v.startDate}T${v.startTime}`), { message: t('calendar.form.errors.end'), path: ['endDate'] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, tc]);
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({
    title: event?.title ?? '',
    type: event?.type ?? 'MEETING',
    allDay: event?.allDay ?? false,
    startDate: event?.startDate ?? date,
    startTime: event?.startTime ?? '09:00',
    endDate: event ? formEndDate(event) : date,
    endTime: event?.endTime ?? '10:00',
    location: event?.location ?? '',
    description: event?.description ?? '',
    attendees: event?.attendeeUserIds ?? [],
  });
  const { register, handleSubmit, reset, watch, setValue, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
      setServerErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, event?.id, date]);
  const allDay = watch('allDay');
  const attendees = watch('attendees');

  const save = useApiMutation<Record<string, unknown>>({
    resource: 'calendar',
    silentError: true,
    mutationFn: (body) => (editing ? api(`/work/calendar/events/${event!.id}`, { method: 'PATCH', body }) : api('/work/calendar/events', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: onClose,
  });
  const remove = useApiMutation<void>({ resource: 'calendar', mutationFn: () => api(`/work/calendar/events/${event!.id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: onClose });

  const submit = handleSubmit((v) => {
    setServerError(null);
    setServerErrors({});
    const body: Record<string, unknown> = { title: v.title, type: v.type, allDay: v.allDay, location: nz(v.location), description: nz(v.description), attendeeUserIds: v.attendees };
    if (v.allDay) Object.assign(body, { startDate: v.startDate, endDate: v.endDate });
    else Object.assign(body, { startsAt: localToIso(v.startDate, v.startTime, tz), endsAt: localToIso(v.endDate, v.endTime, tz) });
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        setServerErrors(fe);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message ?? serverErrors[k];

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={editing ? t('calendar.form.editTitle') : t('calendar.form.createTitle')}
      description={t('calendar.form.tz', { tz })}
      footer={
        <>
          {editing && canDelete ? (
            <Button type="button" variant="ghost" size="sm" className="mr-auto text-danger" onClick={async () => { if (await confirm({ danger: true, title: t('calendar.form.deleteTitle'), body: t('calendar.form.deleteBody') })) remove.mutate(); }}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {tc('actions.delete')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="submit" form={EV_FORM} size="sm" disabled={save.isPending}>{tc('actions.save')}</Button>
        </>
      }
    >
      <form id={EV_FORM} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {serverError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger sm:col-span-2">{serverError}</p> : null}
        <Field id="ev-title" label={t('calendar.form.title')} required error={err('title')} className="sm:col-span-2">{(a) => <Input {...a} {...register('title')} autoComplete="off" />}</Field>
        <Field id="ev-type" label={t('calendar.form.type')} error={err('type')}>
          {(a) => (
            <Select {...a} {...register('type')}>
              {EVENT_TYPES.map((x) => <option key={x} value={x}>{t(`eventType.${x}` as 'eventType.MEETING')}</option>)}
            </Select>
          )}
        </Field>
        <label className="flex items-center gap-2 self-end pb-3 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" {...register('allDay')} />
          {t('calendar.form.allDay')}
        </label>
        <Field id="ev-sd" label={t('calendar.form.startDate')} error={err('startDate')}>{(a) => <Input {...a} {...register('startDate')} type="date" />}</Field>
        {!allDay ? <Field id="ev-st" label={t('calendar.form.startTime')} error={err('startTime')}>{(a) => <Input {...a} {...register('startTime')} type="time" />}</Field> : <div />}
        <Field id="ev-ed" label={t('calendar.form.endDate')} error={err('endDate')}>{(a) => <Input {...a} {...register('endDate')} type="date" />}</Field>
        {!allDay ? <Field id="ev-et" label={t('calendar.form.endTime')} error={err('endTime')}>{(a) => <Input {...a} {...register('endTime')} type="time" />}</Field> : <div />}
        <Field id="ev-loc" label={t('calendar.form.location')} error={err('location')} className="sm:col-span-2">{(a) => <Input {...a} {...register('location')} autoComplete="off" />}</Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-sm font-medium">{t('calendar.form.attendees')}</legend>
          <div className="grid max-h-40 gap-1 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-2">
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[rgb(var(--brand-primary))]"
                  checked={attendees.includes(p.id)}
                  onChange={(e) => setValue('attendees', e.target.checked ? [...attendees, p.id] : attendees.filter((x) => x !== p.id), { shouldDirty: true })}
                />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
        <Field id="ev-desc" label={t('calendar.form.description')} error={err('description')} className="sm:col-span-2">{(a) => <Textarea {...a} {...register('description')} className="min-h-[80px]" />}</Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ view
type Item = { kind: 'event'; at: string; e: CalEvent } | { kind: 'task'; at: string; t: CalTask } | { kind: 'milestone'; at: string; m: CalMilestone };

export function CalendarView() {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const canCreate = useCan('calendar_event:create');
  const canUpdate = useCan('calendar_event:update');
  const people = usePeople();
  const today = todayIn();
  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [focus, setFocus] = useState(today);
  const [selected, setSelected] = useState(today);
  const [layers, setLayers] = useState({ events: true, tasks: true, milestones: true });
  const [sheet, setSheet] = useState<{ event: CalEvent | null; date: string } | null>(null);
  const cellRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [focusTick, setFocusTick] = useState(0);

  const weeks = useMemo(() => (mode === 'month' ? monthGrid(focus) : [Array.from({ length: 7 }, (_, i) => addDays(weekStartOf(focus), i))]), [mode, focus]);
  const from = weeks[0]![0]!;
  const to = weeks[weeks.length - 1]![6]!;
  const layerParam = (['events', 'tasks', 'milestones'] as const).filter((l) => layers[l]).join(',');
  const q = useQuery({
    queryKey: boKey('calendar', 'range', from, to, layerParam),
    queryFn: ({ signal }) => api<CalData>(`/work/calendar?from=${from}&to=${to}&layers=${layerParam || 'events'}`, { signal }),
    placeholderData: (p) => p,
  });
  const data = q.data;
  const tz = data?.timezone ?? 'Asia/Dili';

  const itemsOn = (d: string): Item[] => {
    if (!data) return [];
    const out: Item[] = [];
    if (layers.events) for (const e of data.events) if (e.startDate <= d && e.endDate >= d) out.push({ kind: 'event', at: e.allDay ? '00:00' : (e.startTime ?? '00:00'), e });
    if (layers.milestones) for (const m of data.milestones) if (m.dueDate === d) out.push({ kind: 'milestone', at: '23:58', m });
    if (layers.tasks) for (const tk of data.tasks) if (tk.dueDate === d) out.push({ kind: 'task', at: '23:59', t: tk });
    return out.sort((a, b) => a.at.localeCompare(b.at));
  };

  useEffect(() => {
    if (focusTick) cellRefs.current[focus]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTick]);

  const go = (d: string) => {
    setFocus(d);
    setSelected(d);
    setFocusTick((n) => n + 1);
  };
  const onGridKey = (e: React.KeyboardEvent, d: string) => {
    const step = 1;
    const map: Record<string, () => string> = {
      ArrowLeft: () => addDays(d, -step),
      ArrowRight: () => addDays(d, step),
      ArrowUp: () => addDays(d, -7),
      ArrowDown: () => addDays(d, 7),
      Home: () => weekStartOf(d),
      End: () => addDays(weekStartOf(d), 6),
      PageUp: () => (mode === 'month' ? addMonths(monthStartOf(d), -1).slice(0, 8) + d.slice(8) : addDays(d, -7)),
      PageDown: () => (mode === 'month' ? addMonths(monthStartOf(d), 1).slice(0, 8) + d.slice(8) : addDays(d, 7)),
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      let next = fn();
      if (!isDateString(next)) next = addDays(addMonths(monthStartOf(next), 1), -1); // clamp e.g. 31 Jan + 1 month -> 28/29 Feb
      go(next);
    } else if ((e.key === 'n' || e.key === 'N') && canCreate && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      setSheet({ event: null, date: d });
    }
  };

  const shift = (dir: -1 | 1) => {
    const next = mode === 'month' ? addMonths(monthStartOf(focus), dir).slice(0, 8) + '01' : addDays(focus, dir * 7);
    setFocus(next);
    setSelected(next);
  };
  const title = mode === 'month' ? formatDate(focus, locale, { month: 'long', year: 'numeric' }) : `${formatDate(from, locale, { day: 'numeric', month: 'short' })} - ${formatDate(to, locale, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const weekdays = weeks[0]!;
  const selItems = itemsOn(selected);
  const peopleList = people.data?.items ?? [];

  const chip = (it: Item, compact: boolean) => {
    if (it.kind === 'event') {
      const e = it.e;
      return (
        <span key={`e${e.id}`} onClick={(ev) => { ev.stopPropagation(); setSelected(e.startDate); if (canUpdate) setSheet({ event: e, date: e.startDate }); }} className={cn('block cursor-pointer truncate rounded px-1.5 py-0.5 text-[11px] font-medium', TYPE_STYLE[e.type])} title={e.title}>
          {!e.allDay && e.startTime ? <span className="tabular mr-1 opacity-80">{e.startTime}</span> : null}
          {e.title}
        </span>
      );
    }
    if (it.kind === 'task') return <span key={`t${it.t.id}`} className={cn('block truncate rounded border border-warning/40 px-1.5 py-0.5 text-[11px]', it.t.status === 'DONE' ? 'text-muted-foreground line-through' : 'text-foreground')} title={it.t.title}>{compact ? '' : `${t('calendar.layers.taskPrefix')} `}{it.t.title}</span>;
    return <span key={`m${it.m.id}`} className="block truncate rounded border border-brand-accent-strong/40 px-1.5 py-0.5 text-[11px] text-foreground" title={it.m.name}>{compact ? '' : `${t('calendar.layers.milestonePrefix')} `}{it.m.name}</span>;
  };

  return (
    <>
      <PageHeader
        title={t('calendar.title')}
        subtitle={t('calendar.subtitle', { tz })}
        actions={canCreate ? <Button size="sm" onClick={() => setSheet({ event: null, date: selected })}><Plus className="h-4 w-4" aria-hidden="true" />{t('calendar.new')}</Button> : undefined}
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => shift(-1)} aria-label={mode === 'month' ? t('calendar.prevMonth') : t('calendar.prevWeek')}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></Button>
        <Button size="sm" variant="outline" onClick={() => shift(1)} aria-label={mode === 'month' ? t('calendar.nextMonth') : t('calendar.nextWeek')}><ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
        <Button size="sm" variant="outline" onClick={() => (setFocus(today), setSelected(today))}>{t('calendar.today')}</Button>
        <h2 className="font-display text-lg font-bold capitalize" aria-live="polite">{title}</h2>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <fieldset className="flex items-center gap-3 text-sm">
            <legend className="sr-only">{t('calendar.layers.label')}</legend>
            {(['events', 'tasks', 'milestones'] as const).map((l) => (
              <label key={l} className="flex items-center gap-1.5">
                <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" checked={layers[l]} onChange={(e) => setLayers((s) => ({ ...s, [l]: e.target.checked }))} />
                {t(`calendar.layers.${l}`)}
              </label>
            ))}
          </fieldset>
          <div role="group" aria-label={t('calendar.view')} className="inline-flex rounded-lg border border-border bg-surface-sunken p-0.5">
            {(['month', 'week'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={cn('rounded-md px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', mode === m ? 'bg-surface shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{t(`calendar.${m}`)}</button>
            ))}
          </div>
        </div>
      </div>

      {q.error && !data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
          <div className={cn('overflow-x-auto rounded-xl border border-border bg-surface shadow-sm transition-opacity', q.isFetching ? 'opacity-80' : '')}>
            <div role="grid" aria-label={title} aria-colcount={7} aria-rowcount={weeks.length + 1} className="min-w-[42rem]">
              <div role="row" className="grid grid-cols-7 border-b border-border bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                {weekdays.map((d) => <div key={d} role="columnheader" className="px-2 py-2 text-center font-semibold">{formatDate(d, locale, { weekday: 'short' })}</div>)}
              </div>
              {q.isLoading ? <Skeleton className="m-3 h-64" /> : weeks.map((w) => (
                <div role="row" key={w[0]} className="grid grid-cols-7 border-b border-border last:border-b-0">
                  {w.map((d) => {
                    const items = itemsOn(d);
                    const outside = mode === 'month' && d.slice(0, 7) !== focus.slice(0, 7);
                    const isSel = d === selected;
                    const max = mode === 'week' ? 50 : 3;
                    const label = `${formatDate(d, locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${d === today ? `, ${t('calendar.today')}` : ''}: ${t('calendar.itemCount', { count: items.length })}`;
                    return (
                      <div key={d} role="gridcell" aria-selected={isSel} className={cn('relative border-r border-border last:border-r-0', mode === 'week' ? 'min-h-[18rem]' : 'min-h-[6.5rem]', outside ? 'bg-surface-sunken/40' : '', isSel ? 'bg-brand-tint/40' : '')}>
                        <button
                          type="button"
                          ref={(el) => void (cellRefs.current[d] = el)}
                          tabIndex={d === focus ? 0 : -1}
                          aria-label={label}
                          aria-current={d === today ? 'date' : undefined}
                          onKeyDown={(e) => onGridKey(e, d)}
                          onFocus={() => setFocus(d)}
                          onClick={() => { setFocus(d); setSelected(d); }}
                          onDoubleClick={() => canCreate && setSheet({ event: null, date: d })}
                          className="absolute inset-0 h-full w-full rounded-none text-left focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span className={cn('tabular m-1.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold', d === today ? 'bg-brand-primary text-brand-primary-fg' : outside ? 'text-muted-foreground' : '')}>{Number(d.slice(8))}</span>
                        </button>
                        <div className="pointer-events-none relative mt-8 space-y-0.5 px-1 pb-1" aria-hidden="true">
                          {items.slice(0, max).map((it) => <span key={`${it.kind}${it.kind === 'event' ? it.e.id : it.kind === 'task' ? it.t.id : it.m.id}`} className="pointer-events-auto block">{chip(it, mode === 'month')}</span>)}
                          {items.length > max ? <span className="block px-1 text-[11px] font-medium text-muted-foreground">{t('calendar.more', { count: items.length - max })}</span> : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{t('calendar.keyboardHint')}</p>
          </div>

          <aside aria-labelledby="day-panel" className="rounded-xl border border-border bg-surface p-4 shadow-sm lg:self-start">
            <div className="flex items-start justify-between gap-2">
              <h3 id="day-panel" className="font-display text-base font-bold">{formatDate(selected, locale, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
              {canCreate ? <Button size="sm" variant="outline" onClick={() => setSheet({ event: null, date: selected })} aria-label={t('calendar.addOn', { date: formatDate(selected, locale, { day: 'numeric', month: 'long' }) })}><Plus className="h-4 w-4" aria-hidden="true" /></Button> : null}
            </div>
            <div aria-live="polite" className="mt-3 space-y-2">
              {selItems.length === 0 ? <p className="text-sm text-muted-foreground">{t('calendar.nothing')}</p> : selItems.map((it) => {
                if (it.kind === 'event') {
                  const e = it.e;
                  return (
                    <div key={`e${e.id}`} className="rounded-lg border border-border p-2.5 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold">{e.title}</p>
                        <Badge tone="neutral" className={TYPE_STYLE[e.type]}>{t(`eventType.${e.type}` as 'eventType.MEETING')}</Badge>
                      </div>
                      <p className="tabular mt-0.5 text-xs text-muted-foreground">{e.allDay ? t('calendar.allDay') : `${e.startTime} - ${e.endTime}`}{e.startDate !== e.endDate ? ` (${formatDate(e.startDate, locale, { day: 'numeric', month: 'short' })} - ${formatDate(e.endDate, locale, { day: 'numeric', month: 'short' })})` : ''}</p>
                      {e.location ? <p className="text-xs text-muted-foreground">{e.location}</p> : null}
                      {e.attendeeUserIds.length ? <p className="mt-1 text-xs text-muted-foreground">{t('calendar.attendees', { names: e.attendeeUserIds.map((id) => peopleList.find((p) => p.id === id)?.name ?? '?').join(', ') })}</p> : null}
                      {e.description ? <p className="mt-1 whitespace-pre-wrap text-xs">{e.description}</p> : null}
                      {canUpdate ? <Button size="sm" variant="ghost" className="mt-1 h-8 px-2" onClick={() => setSheet({ event: e, date: e.startDate })}>{t('calendar.edit')}</Button> : null}
                    </div>
                  );
                }
                if (it.kind === 'task') {
                  return (
                    <div key={`t${it.t.id}`} className="flex items-start gap-2 rounded-lg border border-border p-2.5 text-sm">
                      <ListTodo className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="font-medium">{it.t.title}</p>
                        <p className="text-xs text-muted-foreground">{t('calendar.taskDue')} - {t(`status.task.${it.t.status}` as 'status.task.TODO')}{it.t.project ? ` - ${it.t.project.name}` : ''}</p>
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={`m${it.m.id}`} className="flex items-start gap-2 rounded-lg border border-border p-2.5 text-sm">
                    <Flag className="mt-0.5 h-4 w-4 shrink-0 text-brand-accent-strong" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-medium">{it.m.name}</p>
                      <p className="text-xs text-muted-foreground"><Link href={`/app/work/projects/${it.m.projectId}`} className="hover:underline">{it.m.project.name}</Link> - {t(`status.milestone.${it.m.status}` as 'status.milestone.PENDING')}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <ul className="mt-4 flex flex-wrap gap-x-3 gap-y-1 border-t border-border pt-3 text-[11px] text-muted-foreground">
              {EVENT_TYPES.map((x) => <li key={x} className="flex items-center gap-1"><span className={cn('inline-block h-2.5 w-2.5 rounded-sm', TYPE_STYLE[x])} aria-hidden="true" />{t(`eventType.${x}` as 'eventType.MEETING')}</li>)}
              <li className="flex items-center gap-1"><CalendarCheck className="h-3 w-3" aria-hidden="true" />{t('calendar.layers.tasks')}</li>
            </ul>
          </aside>
        </div>
      )}

      <EventSheet open={sheet !== null} onClose={() => setSheet(null)} event={sheet?.event ?? null} date={sheet?.date ?? selected} tz={tz} people={peopleList.map((p) => ({ id: p.id, name: p.name }))} />
    </>
  );
}
