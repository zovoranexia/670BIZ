'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Clock, Download, LogIn, LogOut, Pencil, Plus } from 'lucide-react';
import { DataTable, EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useErrorMessage, useList, useListState, useResource, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, ApiError } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { CheckField, ConfigFormSheet, downloadFile, fmtMinutes, nz, Section, str, todayIso, useEmployeeOptions, ymd, type FieldDef, type FormValues } from './hr-shared';

interface AttRecord {
  id: string;
  employeeId: string;
  employee?: { id: string; employeeNo: string; name: string };
  date: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  status: string;
  workedMinutes: number;
  overtimeMinutes: number;
  source: string;
  notes: string | null;
}
interface ClockState {
  date: string;
  record: AttRecord | null;
  open: boolean;
  schedule: Schedule;
  timezone: string;
}
interface Schedule {
  workStart: string;
  workEnd: string;
  graceMinutes: number;
  workDays: number[];
}
interface DayRow {
  date: string;
  weekday: number;
  status: string;
  computed: boolean;
  checkInAt: string | null;
  checkOutAt: string | null;
  workedMinutes: number;
  overtimeMinutes: number;
  holidayName?: string;
}
interface Totals {
  present: number;
  late: number;
  halfDay: number;
  remote: number;
  onLeave: number;
  absent: number;
  holidays: number;
  workedMinutes: number;
  overtimeMinutes: number;
  scheduledDays: number;
}
interface MonthDetail {
  month: string;
  employee: { id: string; employeeNo: string; name: string } | null;
  days: DayRow[];
  totals: Totals | null;
}
interface MonthSummary {
  month: string;
  employees: ({ id: string; employeeNo: string; name: string } & Totals)[];
}
interface DailyRes {
  date: string;
  nonWorkingDay: boolean;
  holidayName: string | null;
  items: { employeeId: string; employeeNo: string; name: string; status: string; computed: boolean; checkInAt: string | null; checkOutAt: string | null; workedMinutes: number }[];
}

const STATUSES = ['PRESENT', 'LATE', 'HALF_DAY', 'REMOTE', 'ABSENT', 'ON_LEAVE', 'HOLIDAY'] as const;
const timeOnly = (iso: string | null, locale: string) => (iso ? formatDate(iso, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '-');
const hhmm = (iso: string | null) => (iso ? formatDate(iso, 'en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
const monthNow = () => new Date().toISOString().slice(0, 7);

export function AttendanceView() {
  const t = useTranslations('bo.hr');
  const canManage = useCan('attendance:manage');
  return (
    <div>
      <PageHeader
        title={t('attendance.title')}
        subtitle={t('attendance.subtitle')}
        actions={
          <Link href="/app/hr/me" className="text-sm font-semibold text-brand-primary hover:underline">
            {t('me.link')}
          </Link>
        }
      />
      <ClockCard />
      <Tabs defaultValue="records" className="mt-6">
        <TabsList aria-label={t('attendance.title')}>
          <TabsTrigger value="records">{t('attendance.records')}</TabsTrigger>
          <TabsTrigger value="monthly">{t('attendance.monthly')}</TabsTrigger>
          {canManage ? <TabsTrigger value="daily">{t('attendance.daily')}</TabsTrigger> : null}
          {canManage ? <TabsTrigger value="schedule">{t('attendance.schedule')}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="records">
          <RecordsPanel />
        </TabsContent>
        <TabsContent value="monthly">
          <MonthlyPanel />
        </TabsContent>
        {canManage ? (
          <TabsContent value="daily">
            <DailyPanel />
          </TabsContent>
        ) : null}
        {canManage ? (
          <TabsContent value="schedule">
            <SchedulePanel />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ clock in / out
export function ClockCard() {
  const t = useTranslations('bo.hr');
  const locale = useLocale();
  const canRecord = useCan('attendance:record');
  const q = useResource<ClockState>('hr-attendance-state', canRecord ? '/hr/me/attendance/today' : null);
  const act = useApiMutation<'in' | 'out'>({
    resource: ['hr-attendance-state', 'hr-attendance', 'hr-attendance-month', 'hr-attendance-daily'],
    mutationFn: (dir) => api(`/hr/attendance/clock-${dir}`, { method: 'POST', body: {} }),
    successMessage: (_r, dir) => (dir === 'in' ? t('attendance.clockedIn') : t('attendance.clockedOut')),
  });
  if (!canRecord) return null;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.code === 'NO_EMPLOYEE_PROFILE') return <p className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">{t('attendance.noProfile')}</p>;
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  if (!q.data) return <Skeleton className="h-24 w-full" />;
  const s = q.data;
  const done = !!s.record?.checkOutAt;
  return (
    <Section title={t('attendance.today')}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div aria-live="polite" className="space-y-1 text-sm">
          <p className="flex items-center gap-2 font-semibold">
            <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            {formatDate(s.date, locale, { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}
          </p>
          {s.record ? (
            <p>
              <StatusBadge status={s.record.status} label={t(`status.${s.record.status as 'PRESENT'}`)} />
              <span className="ml-2 text-muted-foreground">
                {t('attendance.in')} {timeOnly(s.record.checkInAt, locale)} · {t('attendance.out')} {timeOnly(s.record.checkOutAt, locale)}
              </span>
            </p>
          ) : (
            <p className="text-muted-foreground">{t('attendance.notClockedIn')}</p>
          )}
          <p className="text-xs text-muted-foreground">{t('attendance.scheduleLine', { start: s.schedule.workStart, end: s.schedule.workEnd, grace: s.schedule.graceMinutes })}</p>
        </div>
        <div className="flex gap-2">
          <Button disabled={act.isPending || !!s.record} onClick={() => act.mutate('in')}>
            <LogIn className="h-4 w-4" aria-hidden="true" />
            {t('attendance.clockIn')}
          </Button>
          <Button variant="outline" disabled={act.isPending || !s.open || done} onClick={() => act.mutate('out')}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {t('attendance.clockOut')}
          </Button>
        </div>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ records + corrections
function RecordsPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const toast = useToast();
  const message = useErrorMessage();
  const canManage = useCan('attendance:manage');
  const people = useEmployeeOptions();
  const monthStart = `${monthNow()}-01`;
  const ls = useListState({ from: monthStart, to: '', status: '' });
  const list = useList<AttRecord>('hr-attendance', '/hr/attendance', ls.params);
  const [editing, setEditing] = useState<AttRecord | 'new' | null>(null);
  const [busy, setBusy] = useState(false);

  const save = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-attendance', 'hr-attendance-month', 'hr-attendance-daily', 'hr-attendance-state'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id, body }) => (id ? api(`/hr/attendance/${id}`, { method: 'PATCH', body }) : api('/hr/attendance', { method: 'POST', body })),
  });

  const current = editing && editing !== 'new' ? editing : null;
  const fields = useMemo<FieldDef[]>(
    () => [
      ...(current ? [] : ([{ name: 'employeeId', label: t('f.employee'), type: 'select', required: true, options: (people.data ?? []).filter((p) => p.status !== 'TERMINATED' && p.status !== 'RESIGNED').map((p) => ({ value: p.id, label: p.name })) }, { name: 'date', label: tc('fields.date'), type: 'date', required: true }] as FieldDef[])),
      { name: 'checkInTime', label: t('attendance.in'), type: 'time' },
      { name: 'checkOutTime', label: t('attendance.out'), type: 'time' },
      { name: 'status', label: t('f.status'), type: 'select', options: STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })), emptyLabel: t('attendance.autoStatus') },
      { name: 'notes', label: tc('fields.notes') },
      { name: 'reason', label: t('attendance.reason'), required: true, wide: true, hint: t('attendance.reasonHint') },
    ],
    [t, tc, people.data, current],
  );
  const initial: FormValues = { employeeId: '', date: todayIso(), checkInTime: hhmm(current?.checkInAt ?? null), checkOutTime: hhmm(current?.checkOutAt ?? null), status: '', notes: current?.notes ?? '', reason: '' };

  const exportCsv = async () => {
    setBusy(true);
    try {
      const from = String(ls.filters.from) || monthStart;
      const to = String(ls.filters.to) || todayIso();
      await downloadFile(`/hr/attendance/export?from=${from}&to=${to}`, `attendance_${from}_${to}.csv`);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  };

  const cols: Column<AttRecord>[] = [
    { key: 'date', header: tc('fields.date'), cell: (r) => <span className="font-semibold">{formatDate(r.date, locale)}</span> },
    ...(canManage ? [{ key: 'employee', header: t('f.employee'), cell: (r: AttRecord) => r.employee?.name ?? '-' } as Column<AttRecord>] : []),
    { key: 'in', header: t('attendance.in'), cell: (r) => timeOnly(r.checkInAt, locale) },
    { key: 'out', header: t('attendance.out'), cell: (r) => timeOnly(r.checkOutAt, locale) },
    { key: 'worked', header: t('attendance.worked'), cell: (r) => fmtMinutes(r.workedMinutes), align: 'right', hideBelow: 'sm' },
    { key: 'overtime', header: t('attendance.overtime'), cell: (r) => (r.overtimeMinutes ? fmtMinutes(r.overtimeMinutes) : '-'), align: 'right', hideBelow: 'md' },
    { key: 'status', header: t('f.status'), cell: (r) => <StatusBadge status={r.status} label={t(`status.${r.status as 'PRESENT'}`)} /> },
    ...(canManage ? [{ key: 'edit', header: '', align: 'right', cell: (r: AttRecord) => (
      <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${r.employee?.name ?? ''} ${ymd(r.date)}`} onClick={() => setEditing(r)}>
        <Pencil className="h-4 w-4" aria-hidden="true" />
      </Button>
    ) } as Column<AttRecord>] : []),
  ];

  return (
    <>
      <DataTable
        caption={t('attendance.records')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={canManage ? ls.search : undefined}
        onSearch={canManage ? ls.setSearch : undefined}
        searchPlaceholder={t('attendance.searchEmployee')}
        emptyTitle={t('attendance.empty')}
        toolbar={
          <>
            <label className="flex items-center gap-1.5 text-sm">
              <span className="text-muted-foreground">{tc('fields.from')}</span>
              <Input type="date" className="h-9 w-40" value={String(ls.filters.from)} onChange={(e) => ls.setFilters({ from: e.target.value })} />
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <span className="text-muted-foreground">{tc('fields.to')}</span>
              <Input type="date" className="h-9 w-40" value={String(ls.filters.to)} onChange={(e) => ls.setFilters({ to: e.target.value })} />
            </label>
            <Select aria-label={t('f.status')} className="h-9 w-40" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            {canManage ? (
              <span className="ml-auto flex gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void exportCsv()}>
                  <Download className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.exportCsv')}
                </Button>
                <Button size="sm" onClick={() => setEditing('new')}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('attendance.addManual')}
                </Button>
              </span>
            ) : null}
          </>
        }
      />
      <ConfigFormSheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        formId="attendance-form"
        title={current ? t('attendance.correct') : t('attendance.addManual')}
        description={t('attendance.auditNote')}
        fields={fields}
        initial={initial}
        onSubmit={(v) => {
          const body: Record<string, unknown> = { checkInTime: nz(v.checkInTime), checkOutTime: nz(v.checkOutTime), notes: nz(v.notes), reason: str(v.reason).trim() };
          if (nz(v.status)) body.status = v.status;
          if (!current) {
            body.employeeId = v.employeeId;
            body.date = v.date;
          }
          return save.mutateAsync({ id: current?.id, body });
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------ monthly
function MonthlyPanel() {
  const t = useTranslations('bo.hr');
  const locale = useLocale();
  const canManage = useCan('attendance:manage');
  const [month, setMonth] = useState(monthNow());
  const [selected, setSelected] = useState<string | null>(null);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const path = canManage && !selected ? `/hr/attendance/monthly?month=${month}` : `/hr/attendance/monthly?month=${month}${selected ? `&employeeId=${selected}` : ''}`;
  const q = useResource<MonthDetail & MonthSummary>('hr-attendance-month', validMonth ? path : null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field id="att-month" label={t('attendance.month')}>
          {(aria) => <Input {...aria} type="month" className="h-9 w-44" value={month} onChange={(e) => setMonth(e.target.value)} />}
        </Field>
        {selected ? (
          <Button variant="outline" size="sm" onClick={() => setSelected(null)}>
            {t('attendance.allEmployees')}
          </Button>
        ) : null}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-48 w-full" />
      ) : q.data.employees ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('attendance.monthly')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.employee')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.sumPresent')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.sumLate')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.sumAbsent')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.sumLeave')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.worked')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.overtime')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.employees.map((e) => (
                <tr key={e.id}>
                  <td className="px-3 py-2.5">
                    <button type="button" className="font-semibold hover:text-brand-primary hover:underline" onClick={() => setSelected(e.id)}>
                      {e.name}
                    </button>
                  </td>
                  <td className="tabular px-3 py-2.5 text-right">{e.present}</td>
                  <td className="tabular px-3 py-2.5 text-right">{e.late}</td>
                  <td className={`tabular px-3 py-2.5 text-right ${e.absent ? 'font-semibold text-danger' : ''}`}>{e.absent}</td>
                  <td className="tabular px-3 py-2.5 text-right">{e.onLeave}</td>
                  <td className="tabular px-3 py-2.5 text-right">{fmtMinutes(e.workedMinutes)}</td>
                  <td className="tabular px-3 py-2.5 text-right">{e.overtimeMinutes ? fmtMinutes(e.overtimeMinutes) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Section title={q.data.employee?.name ?? t('attendance.monthly')}>
          {q.data.totals ? (
            <p className="mb-3 text-sm text-muted-foreground">
              {t('attendance.totalsLine', { present: q.data.totals.present, late: q.data.totals.late, absent: q.data.totals.absent, leave: q.data.totals.onLeave, worked: fmtMinutes(q.data.totals.workedMinutes) })}
            </p>
          ) : null}
          {q.data.days.length === 0 ? (
            <EmptyState title={t('attendance.empty')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[28rem] text-sm">
                <caption className="sr-only">{t('attendance.monthly')}</caption>
                <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 text-left font-semibold">{t('attendance.day')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{t('f.status')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{t('attendance.in')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{t('attendance.out')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{t('attendance.worked')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {q.data.days.map((d) => (
                    <tr key={d.date} className={d.status === 'WEEKEND' || d.status === 'NOT_EMPLOYED' ? 'text-muted-foreground' : ''}>
                      <td className="py-1.5">{formatDate(d.date, locale, { weekday: 'short', day: '2-digit', month: 'short' })}</td>
                      <td className="py-1.5">
                        <StatusBadge status={d.status} label={d.holidayName && d.status === 'HOLIDAY' ? `${t('status.HOLIDAY')}: ${d.holidayName}` : t(`status.${d.status as 'PRESENT'}`)} />
                      </td>
                      <td className="py-1.5">{timeOnly(d.checkInAt, locale)}</td>
                      <td className="py-1.5">{timeOnly(d.checkOutAt, locale)}</td>
                      <td className="tabular py-1.5 text-right">{d.workedMinutes ? fmtMinutes(d.workedMinutes) : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ daily (HR)
function DailyPanel() {
  const t = useTranslations('bo.hr');
  const locale = useLocale();
  const [date, setDate] = useState(todayIso());
  const q = useResource<DailyRes>('hr-attendance-daily', /^\d{4}-\d{2}-\d{2}$/.test(date) ? `/hr/attendance/daily?date=${date}` : null);
  return (
    <div className="space-y-3">
      <Field id="att-date" label={t('attendance.date')}>
        {(aria) => <Input {...aria} type="date" className="h-9 w-44" value={date} onChange={(e) => setDate(e.target.value)} />}
      </Field>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <>
          {q.data.holidayName ? <p className="text-sm text-muted-foreground">{t('attendance.holidayLine', { name: q.data.holidayName })}</p> : null}
          <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
            <table className="w-full min-w-[32rem] text-sm">
              <caption className="sr-only">{t('attendance.daily')}</caption>
              <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.employee')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.status')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('attendance.in')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('attendance.out')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('attendance.worked')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {q.data.items.map((i) => (
                  <tr key={i.employeeId}>
                    <td className="px-3 py-2.5 font-semibold">{i.name}</td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={i.status} label={t(`status.${i.status as 'PRESENT'}`)} />
                    </td>
                    <td className="px-3 py-2.5">{timeOnly(i.checkInAt, locale)}</td>
                    <td className="px-3 py-2.5">{timeOnly(i.checkOutAt, locale)}</td>
                    <td className="tabular px-3 py-2.5 text-right">{i.workedMinutes ? fmtMinutes(i.workedMinutes) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ schedule setting (HR)
function SchedulePanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const q = useResource<Schedule & { timezone: string }>('hr-schedule', '/hr/settings/attendance');
  const [draft, setDraft] = useState<Schedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const message = useErrorMessage();
  const save = useApiMutation<Schedule>({ resource: ['hr-schedule', 'hr-attendance-state', 'hr-attendance-month', 'hr-attendance-daily'], silentError: true, successMessage: tc('toast.saved'), mutationFn: (b) => api('/hr/settings/attendance', { method: 'PUT', body: b }), onSuccess: () => setDraft(null) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  const s = draft ?? q.data;
  const set = (patch: Partial<Schedule>) => setDraft({ ...s, ...patch });
  const days = [1, 2, 3, 4, 5, 6, 7];
  return (
    <Section title={t('attendance.schedule')}>
      <form
        className="grid max-w-xl gap-4 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          save.mutate({ workStart: s.workStart, workEnd: s.workEnd, graceMinutes: Number(s.graceMinutes), workDays: s.workDays }, { onError: (err) => setError(message(err)) });
        }}
      >
        <Field id="sch-start" label={t('attendance.workStart')}>
          {(aria) => <Input {...aria} type="time" value={s.workStart} onChange={(e) => set({ workStart: e.target.value })} />}
        </Field>
        <Field id="sch-end" label={t('attendance.workEnd')}>
          {(aria) => <Input {...aria} type="time" value={s.workEnd} onChange={(e) => set({ workEnd: e.target.value })} />}
        </Field>
        <Field id="sch-grace" label={t('attendance.grace')} hint={t('attendance.graceHint')}>
          {(aria) => <Input {...aria} type="number" min={0} max={240} value={s.graceMinutes} onChange={(e) => set({ graceMinutes: Number(e.target.value) })} />}
        </Field>
        <fieldset className="sm:col-span-3">
          <legend className="mb-1 text-sm font-medium">{t('attendance.workDays')}</legend>
          <div className="flex flex-wrap gap-x-4">
            {days.map((d) => (
              <CheckField key={d} id={`sch-day-${d}`} label={t(`weekday.${d as 1}`)} checked={s.workDays.includes(d)} onChange={(on) => set({ workDays: on ? [...s.workDays, d].sort() : s.workDays.filter((x) => x !== d) })} />
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-muted-foreground sm:col-span-3">{t('attendance.timezoneNote', { tz: q.data.timezone })}</p>
        {error ? (
          <p role="alert" className="text-sm font-medium text-danger sm:col-span-3">
            {error}
          </p>
        ) : null}
        <div className="sm:col-span-3">
          <Button type="submit" disabled={save.isPending || !draft}>
            {tc('actions.save')}
          </Button>
        </div>
      </form>
    </Section>
  );
}
