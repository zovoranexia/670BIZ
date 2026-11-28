'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { DataTable, EmptyState, ErrorState, FormSheet, PageHeader, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { CheckField, ConfigFormSheet, fieldErrors, nz, Section, str, todayIso, useEmployeeOptions, type FieldDef, type FormValues } from './hr-shared';

interface LeaveType {
  id: string;
  name: string;
  code: string;
  defaultDaysPerYear: string;
  isPaid: boolean;
  requiresApproval: boolean;
  carryOverMaxDays: string;
  color: string | null;
  isActive: boolean;
}
interface LeaveRequest {
  id: string;
  employeeId: string;
  employee?: { id: string; employeeNo: string; name: string };
  leaveTypeId: string;
  leaveType?: { id: string; name: string; code: string; isPaid: boolean; color: string | null };
  startDate: string;
  endDate: string;
  days: string;
  isHalfDay: boolean;
  reason: string | null;
  status: string;
  decisionNote: string | null;
  canDecide: boolean;
  isOwn: boolean;
}
interface Balance {
  id: string;
  employeeId: string;
  employee: { id: string; employeeNo: string; name: string };
  leaveType: { id: string; name: string; code: string; isPaid: boolean };
  year: number;
  entitled: string;
  carriedOver: string;
  used: string;
  remaining: string;
}
interface CalendarRes {
  from: string;
  to: string;
  workDays: number[];
  holidays: { date: string; name: string }[];
  requests: { id: string; employeeName: string; leaveType: { name: string; color: string | null }; startDate: string; endDate: string; days: string; isHalfDay: boolean; status: string }[];
}
interface Holiday {
  id: string;
  date: string;
  name: string;
}

const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;

export function LeaveView() {
  const t = useTranslations('bo.hr');
  const canApprove = useCan('leave:approve');
  const canTypes = useCan('leave:manage_types');
  return (
    <div>
      <PageHeader title={t('leave.title')} subtitle={t('leave.subtitle')} />
      {!canApprove ? <MyBalances /> : null}
      <Tabs defaultValue="requests" className="mt-6">
        <TabsList aria-label={t('leave.title')}>
          <TabsTrigger value="requests">{t('leave.requests')}</TabsTrigger>
          <TabsTrigger value="calendar">{t('leave.calendar')}</TabsTrigger>
          {canApprove ? <TabsTrigger value="balances">{t('leave.balances')}</TabsTrigger> : null}
          <TabsTrigger value="holidays">{t('leave.holidays')}</TabsTrigger>
          {canTypes ? <TabsTrigger value="types">{t('leave.types')}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="requests">
          <RequestsPanel />
        </TabsContent>
        <TabsContent value="calendar">
          <CalendarPanel />
        </TabsContent>
        {canApprove ? (
          <TabsContent value="balances">
            <BalancesPanel />
          </TabsContent>
        ) : null}
        <TabsContent value="holidays">
          <HolidaysPanel />
        </TabsContent>
        {canTypes ? (
          <TabsContent value="types">
            <TypesPanel />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

function MyBalances() {
  const t = useTranslations('bo.hr');
  const year = Number(todayIso().slice(0, 4));
  const q = useResource<Balance[]>('hr-balances', `/hr/leave/balances?year=${year}`);
  if (q.isError || !q.data || q.data.length === 0) return null;
  return (
    <section aria-label={t('leave.myBalances')} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {q.data.map((b) => (
        <StatCard key={b.id} label={b.leaveType.name} value={t('leave.daysLeft', { days: b.remaining })} hint={t('leave.usedOf', { used: b.used, total: String(Number(b.entitled) + Number(b.carriedOver)) })} />
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ requests
function RequestsPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canRequest = useCan('leave:request');
  const ls = useListState({ status: '' });
  const list = useList<LeaveRequest>('hr-leave', '/hr/leave/requests', ls.params);
  const [newOpen, setNewOpen] = useState(false);
  const [rejecting, setRejecting] = useState<LeaveRequest | null>(null);

  const decide = useApiMutation<{ id: string; action: 'approve' | 'cancel' }>({
    resource: ['hr-leave', 'hr-balances', 'hr-attendance-month', 'hr-attendance-daily'],
    mutationFn: ({ id, action }) => api(`/hr/leave/requests/${id}/${action}`, { method: 'POST', body: {} }),
    successMessage: (_r, v) => (v.action === 'approve' ? t('leave.approved') : t('leave.cancelled')),
  });
  const reject = useApiMutation<{ id: string; note: string }>({ resource: ['hr-leave'], silentError: true, successMessage: t('leave.rejected'), mutationFn: ({ id, note }) => api(`/hr/leave/requests/${id}/reject`, { method: 'POST', body: { note } }) });

  const cols: Column<LeaveRequest>[] = [
    { key: 'employee', header: t('f.employee'), cell: (r) => <span className="font-semibold">{r.employee?.name ?? '-'}</span> },
    { key: 'type', header: t('leave.type'), cell: (r) => r.leaveType?.name ?? '-', hideBelow: 'sm' },
    { key: 'dates', header: t('leave.dates'), cell: (r) => (r.startDate === r.endDate ? formatDate(r.startDate, locale) : `${formatDate(r.startDate, locale)} - ${formatDate(r.endDate, locale)}`) },
    { key: 'days', header: t('leave.days'), align: 'right', cell: (r) => <span className="tabular">{r.days}</span> },
    { key: 'status', header: t('f.status'), cell: (r) => <StatusBadge status={r.status} label={t(`status.${r.status as 'PENDING'}`)} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1">
          {r.status === 'PENDING' && r.canDecide ? (
            <>
              <Button size="sm" variant="outline" disabled={decide.isPending} aria-label={`${tc('actions.approve')}: ${r.employee?.name ?? ''}`} onClick={() => decide.mutate({ id: r.id, action: 'approve' })}>
                <Check className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{tc('actions.approve')}</span>
              </Button>
              <Button size="sm" variant="outline" aria-label={`${tc('actions.reject')}: ${r.employee?.name ?? ''}`} onClick={() => setRejecting(r)}>
                <X className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{tc('actions.reject')}</span>
              </Button>
            </>
          ) : null}
          {(r.status === 'PENDING' || r.status === 'APPROVED') && (r.isOwn || r.canDecide) ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (await confirm({ danger: true, title: t('leave.cancelTitle'), body: r.status === 'APPROVED' ? t('leave.cancelApprovedBody') : t('leave.cancelBody'), confirmLabel: t('leave.cancelConfirm') })) decide.mutate({ id: r.id, action: 'cancel' });
              }}
            >
              {t('leave.cancel')}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <>
      <DataTable
        caption={t('leave.requests')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        emptyTitle={t('leave.empty')}
        emptyBody={t('leave.emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('f.status')} className="h-9 w-44" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            {canRequest ? (
              <Button size="sm" className="ml-auto" onClick={() => setNewOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('leave.newRequest')}
              </Button>
            ) : null}
          </>
        }
      />
      <LeaveRequestSheet open={newOpen} onOpenChange={setNewOpen} />
      <ConfigFormSheet
        open={rejecting !== null}
        onOpenChange={(o) => !o && setRejecting(null)}
        formId="leave-reject-form"
        title={t('leave.rejectTitle')}
        description={rejecting ? `${rejecting.employee?.name ?? ''} · ${rejecting.startDate}` : undefined}
        submitLabel={tc('actions.reject')}
        fields={[{ name: 'note', label: t('leave.decisionNote'), type: 'textarea', required: true, maxLength: 500 }]}
        initial={{ note: '' }}
        onSubmit={(v) => reject.mutateAsync({ id: rejecting!.id, note: str(v.note).trim() })}
      />
    </>
  );
}

function LeaveRequestSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const canApprove = useCan('leave:approve');
  const people = useEmployeeOptions();
  const types = useResource<LeaveType[]>('hr-leave-types', open ? '/hr/leave/types' : null);
  const [v, setV] = useState({ employeeId: '', leaveTypeId: '', startDate: todayIso(), endDate: todayIso(), isHalfDay: false, reason: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(v.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(v.endDate) && v.startDate <= v.endDate;
  const preview = useResource<{ days: string; holidays: string[] }>('hr-leave-preview', open && valid ? `/hr/leave/working-days?startDate=${v.startDate}&endDate=${v.endDate}&isHalfDay=${v.isHalfDay}` : null, [v.startDate, v.endDate, v.isHalfDay]);

  const save = useApiMutation<Record<string, unknown>>({ resource: ['hr-leave', 'hr-balances'], silentError: true, successMessage: t('leave.requested'), mutationFn: (body) => api('/hr/leave/requests', { method: 'POST', body }) });
  const formId = 'leave-request-form';
  const set = (patch: Partial<typeof v>) => setV((cur) => ({ ...cur, ...patch }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const errs: Record<string, string> = {};
    if (!v.leaveTypeId) errs.leaveTypeId = tc('errors.required');
    if (!valid) errs.endDate = tc('errors.invalidDate');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await save.mutateAsync({ employeeId: v.employeeId || undefined, leaveTypeId: v.leaveTypeId, startDate: v.startDate, endDate: v.endDate, isHalfDay: v.isHalfDay, reason: nz(v.reason) });
      onOpenChange(false);
      setV({ employeeId: '', leaveTypeId: '', startDate: todayIso(), endDate: todayIso(), isHalfDay: false, reason: '' });
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(fe);
      if (!Object.keys(fe).length) setFormError(errorMessage(err));
    }
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('leave.newRequest')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={save.isPending}>
            {t('leave.submitRequest')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
        {canApprove ? (
          <Field id="lr-emp" label={t('leave.onBehalf')} hint={t('leave.onBehalfHint')}>
            {(aria) => (
              <Select {...aria} value={v.employeeId} onChange={(e) => set({ employeeId: e.target.value })}>
                <option value="">{t('leave.myself')}</option>
                {(people.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field id="lr-type" label={t('leave.type')} required error={errors.leaveTypeId}>
          {(aria) => (
            <Select {...aria} value={v.leaveTypeId} onChange={(e) => set({ leaveTypeId: e.target.value })}>
              <option value="">{t('leave.chooseType')}</option>
              {(types.data ?? []).filter((x) => x.isActive).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} {x.isPaid ? '' : `(${t('leave.unpaid')})`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="lr-start" label={t('leave.startDate')} required error={errors.startDate}>
            {(aria) => <Input {...aria} type="date" value={v.startDate} onChange={(e) => set({ startDate: e.target.value, endDate: v.isHalfDay || v.endDate < e.target.value ? e.target.value : v.endDate })} />}
          </Field>
          <Field id="lr-end" label={t('leave.endDate')} required error={errors.endDate}>
            {(aria) => <Input {...aria} type="date" value={v.endDate} min={v.startDate} disabled={v.isHalfDay} onChange={(e) => set({ endDate: e.target.value })} />}
          </Field>
        </div>
        <CheckField id="lr-half" label={t('leave.halfDay')} checked={v.isHalfDay} onChange={(on) => set({ isHalfDay: on, endDate: on ? v.startDate : v.endDate })} />
        <p aria-live="polite" className="rounded-lg bg-surface-sunken px-3 py-2 text-sm">
          {preview.data ? t('leave.previewDays', { days: preview.data.days }) : preview.isError ? errorMessage(preview.error) : t('leave.previewPending')}
          {preview.data?.holidays.length ? <span className="block text-xs text-muted-foreground">{t('leave.previewHolidays', { count: preview.data.holidays.length })}</span> : null}
        </p>
        <Field id="lr-reason" label={t('leave.reason')} optionalText={tc('fields.none')}>
          {(aria) => <Textarea {...aria} value={v.reason} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />}
        </Field>
        {formError ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {formError}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------ calendar
function CalendarPanel() {
  const t = useTranslations('bo.hr');
  const locale = useLocale();
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const from = first.toISOString().slice(0, 10);
  const to = last.toISOString().slice(0, 10);
  const q = useResource<CalendarRes>('hr-leave-calendar', valid ? `/hr/leave/calendar?from=${from}&to=${to}` : null);

  const cells = useMemo(() => {
    if (!valid) return [];
    const lead = (first.getUTCDay() + 6) % 7; // Monday-first grid
    const out: (string | null)[] = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= last.getUTCDate(); d++) out.push(`${month}-${String(d).padStart(2, '0')}`);
    while (out.length % 7) out.push(null);
    return out;
  }, [month, valid]); // eslint-disable-line react-hooks/exhaustive-deps

  const weekdayLabels = [1, 2, 3, 4, 5, 6, 7] as const;
  return (
    <div className="space-y-3">
      <Field id="cal-month" label={t('attendance.month')}>
        {(aria) => <Input {...aria} type="month" className="h-9 w-44" value={month} onChange={(e) => setMonth(e.target.value)} />}
      </Field>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {!q.data && !q.isError ? <Skeleton className="h-64 w-full" /> : null}
      {q.data ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] table-fixed border-collapse text-xs">
            <caption className="sr-only">{t('leave.calendar')}</caption>
            <thead>
              <tr>
                {weekdayLabels.map((d) => (
                  <th key={d} scope="col" className="border border-border bg-surface-sunken px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-muted-foreground">
                    {t(`weekdayShort.${d}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: cells.length / 7 }, (_, w) => (
                <tr key={w}>
                  {cells.slice(w * 7, w * 7 + 7).map((date, i) => {
                    if (!date) return <td key={i} className="h-24 border border-border bg-surface-sunken/40" />;
                    const hol = q.data!.holidays.find((h) => h.date === date);
                    const items = q.data!.requests.filter((r) => r.startDate.slice(0, 10) <= date && r.endDate.slice(0, 10) >= date);
                    return (
                      <td key={date} className={`h-24 border border-border p-1 align-top ${hol ? 'bg-info-soft' : 'bg-surface'}`}>
                        <div className="mb-1 font-semibold">{Number(date.slice(8))}</div>
                        {hol ? <div className="mb-1 truncate text-info">{hol.name}</div> : null}
                        <ul className="space-y-0.5">
                          {items.slice(0, 3).map((r) => (
                            <li key={r.id} title={`${r.employeeName} · ${r.leaveType.name} · ${t(`status.${r.status as 'PENDING'}`)}`} className={`truncate rounded px-1 py-0.5 ${r.status === 'PENDING' ? 'border border-dashed border-warning bg-warning-soft' : 'bg-brand-tint'}`}>
                              {r.employeeName}
                              {r.status === 'PENDING' ? ` (${t('status.PENDING')})` : ''}
                            </li>
                          ))}
                          {items.length > 3 ? <li className="text-muted-foreground">{t('leave.more', { count: items.length - 3 })}</li> : null}
                        </ul>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {q.data && q.data.requests.length > 0 ? (
        <Section title={t('leave.calendarList')}>
          <ul className="divide-y divide-border text-sm">
            {q.data.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-semibold">{r.employeeName}</span>
                <span className="text-muted-foreground">
                  {r.leaveType.name} · {formatDate(r.startDate, locale)}
                  {r.startDate !== r.endDate ? ` - ${formatDate(r.endDate, locale)}` : ''} · {r.days}
                </span>
                <StatusBadge status={r.status} label={t(`status.${r.status as 'PENDING'}`)} />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ balances (HR)
function BalancesPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const canTypes = useCan('leave:manage_types');
  const confirm = useConfirm();
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)));
  const [adjust, setAdjust] = useState<Balance | null>(null);
  const q = useResource<Balance[]>('hr-balances', `/hr/leave/balances?year=${year}`, [year]);
  const allocate = useApiMutation<boolean>({ resource: 'hr-balances', successMessage: (r) => t('leave.allocated', { count: (r as unknown as { created: number }).created }), mutationFn: (carryOver) => api('/hr/leave/balances/allocate', { method: 'POST', body: { year, carryOver } }) });
  const save = useApiMutation<{ id: string; body: Record<string, unknown> }>({ resource: 'hr-balances', silentError: true, successMessage: tc('toast.saved'), mutationFn: ({ id, body }) => api(`/hr/leave/balances/${id}`, { method: 'PATCH', body }) });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field id="bal-year" label={t('leave.year')}>
          {(aria) => <Input {...aria} type="number" min={2000} max={2100} className="h-9 w-28" value={year} onChange={(e) => setYear(Number(e.target.value) || year)} />}
        </Field>
        {canTypes ? (
          <>
            {([false, true] as const).map((carry) => (
              <Button
                key={String(carry)}
                variant="outline"
                size="sm"
                disabled={allocate.isPending}
                onClick={async () => {
                  if (await confirm({ title: t('leave.allocateTitle', { year }), body: carry ? t('leave.allocateCarryBody') : t('leave.allocateBody'), confirmLabel: t('leave.allocate') })) allocate.mutate(carry);
                }}
              >
                {carry ? t('leave.allocateCarry') : t('leave.allocate')}
              </Button>
            ))}
          </>
        ) : null}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-48 w-full" />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('leave.noBalances')}>{t('leave.noBalancesBody')}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('leave.balances')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.employee')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('leave.type')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('leave.entitled')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('leave.carriedOver')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('leave.used')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('leave.remaining')}</th>
                <th scope="col" className="px-3 py-2.5"><span className="sr-only">{tc('actions.actions')}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.map((b) => (
                <tr key={b.id}>
                  <td className="px-3 py-2.5 font-semibold">{b.employee.name}</td>
                  <td className="px-3 py-2.5">{b.leaveType.name}</td>
                  <td className="tabular px-3 py-2.5 text-right">{b.entitled}</td>
                  <td className="tabular px-3 py-2.5 text-right">{b.carriedOver}</td>
                  <td className="tabular px-3 py-2.5 text-right">{b.used}</td>
                  <td className="tabular px-3 py-2.5 text-right font-semibold">{b.remaining}</td>
                  <td className="px-3 py-2.5 text-right">
                    {canTypes ? (
                      <Button variant="ghost" size="icon" aria-label={`${t('leave.adjust')}: ${b.employee.name} ${b.leaveType.name}`} onClick={() => setAdjust(b)}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfigFormSheet
        open={adjust !== null}
        onOpenChange={(o) => !o && setAdjust(null)}
        formId="balance-form"
        title={t('leave.adjust')}
        description={adjust ? `${adjust.employee.name} · ${adjust.leaveType.name} · ${adjust.year}` : undefined}
        fields={[
          { name: 'entitled', label: t('leave.entitled'), type: 'money', required: true, hint: adjust ? t('leave.usedHint', { used: adjust.used }) : undefined },
          { name: 'carriedOver', label: t('leave.carriedOver'), type: 'money', required: true },
        ]}
        initial={{ entitled: adjust?.entitled ?? '', carriedOver: adjust?.carriedOver ?? '' }}
        onSubmit={(v) => save.mutateAsync({ id: adjust!.id, body: { entitled: str(v.entitled), carriedOver: str(v.carriedOver) } })}
      />
    </div>
  );
}

// ------------------------------------------------------------------ holidays
function HolidaysPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canTypes = useCan('leave:manage_types');
  const confirm = useConfirm();
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)));
  const [open, setOpen] = useState(false);
  const q = useResource<Holiday[]>('hr-holidays', `/hr/leave/holidays?year=${year}`, [year]);
  const add = useApiMutation<Record<string, unknown>>({ resource: ['hr-holidays', 'hr-leave-calendar', 'hr-leave-preview'], silentError: true, successMessage: tc('toast.created'), mutationFn: (body) => api('/hr/leave/holidays', { method: 'POST', body }) });
  const remove = useApiMutation<string>({ resource: ['hr-holidays', 'hr-leave-calendar', 'hr-leave-preview'], successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/leave/holidays/${id}`, { method: 'DELETE' }) });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field id="hol-year" label={t('leave.year')}>
          {(aria) => <Input {...aria} type="number" min={2000} max={2100} className="h-9 w-28" value={year} onChange={(e) => setYear(Number(e.target.value) || year)} />}
        </Field>
        {canTypes ? (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('leave.addHoliday')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{t('leave.holidayNote')}</p>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-32 w-full" />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('leave.noHolidays')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface text-sm shadow-sm">
          {q.data.map((h) => (
            <li key={h.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <span>
                <span className="tabular mr-3 font-semibold">{formatDate(h.date, locale, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</span>
                {h.name}
              </span>
              {canTypes ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${tc('actions.delete')}: ${h.name}`}
                  onClick={async () => {
                    if (await confirm({ danger: true, body: t('leave.deleteHolidayBody', { name: h.name }) })) remove.mutate(h.id);
                  }}
                >
                  <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ConfigFormSheet
        open={open}
        onOpenChange={setOpen}
        formId="holiday-form"
        title={t('leave.addHoliday')}
        fields={[
          { name: 'date', label: tc('fields.date'), type: 'date', required: true },
          { name: 'name', label: tc('fields.name'), required: true, maxLength: 120 },
        ]}
        initial={{ date: `${year}-01-01`, name: '' }}
        onSubmit={(v) => add.mutateAsync({ date: v.date, name: str(v.name).trim() })}
      />
    </div>
  );
}

// ------------------------------------------------------------------ types (HR)
function TypesPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const [editing, setEditing] = useState<LeaveType | 'new' | null>(null);
  const q = useResource<LeaveType[]>('hr-leave-types', '/hr/leave/types');
  const save = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-leave-types', 'hr-balances'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id, body }) => (id ? api(`/hr/leave/types/${id}`, { method: 'PATCH', body }) : api('/hr/leave/types', { method: 'POST', body })),
  });
  const remove = useApiMutation<string>({ resource: 'hr-leave-types', successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/leave/types/${id}`, { method: 'DELETE' }) });
  const current = editing && editing !== 'new' ? editing : null;
  const fields: FieldDef[] = [
    { name: 'name', label: tc('fields.name'), required: true, maxLength: 100 },
    { name: 'code', label: t('f.code'), required: true, maxLength: 20 },
    { name: 'defaultDaysPerYear', label: t('leave.daysPerYear'), type: 'money', hint: t('leave.daysPerYearHint') },
    { name: 'carryOverMaxDays', label: t('leave.carryOverMax'), type: 'money' },
    { name: 'isPaid', label: t('leave.paidType'), type: 'checkbox', hint: t('leave.paidHint') },
    { name: 'requiresApproval', label: t('leave.needsApproval'), type: 'checkbox' },
    { name: 'isActive', label: tc('fields.active'), type: 'checkbox' },
  ];
  const initial: FormValues = {
    name: current?.name ?? '',
    code: current?.code ?? '',
    defaultDaysPerYear: current?.defaultDaysPerYear ?? '0',
    carryOverMaxDays: current?.carryOverMaxDays ?? '0',
    isPaid: current?.isPaid ?? true,
    requiresApproval: current?.requiresApproval ?? true,
    isActive: current?.isActive ?? true,
  };
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('leave.newType')}
        </Button>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-32 w-full" />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('leave.noTypes')} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">{t('leave.types')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{tc('fields.name')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('leave.daysPerYear')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{tc('fields.type')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.status')}</th>
                <th scope="col" className="px-3 py-2.5"><span className="sr-only">{tc('actions.actions')}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.map((x) => (
                <tr key={x.id}>
                  <td className="px-3 py-2.5 font-semibold">
                    {x.name} <span className="text-xs font-normal text-muted-foreground">{x.code}</span>
                  </td>
                  <td className="tabular px-3 py-2.5 text-right">{x.defaultDaysPerYear}</td>
                  <td className="px-3 py-2.5">{x.isPaid ? t('leave.paid') : t('leave.unpaid')}</td>
                  <td className="px-3 py-2.5">
                    <StatusBadge status={x.isActive ? 'ACTIVE' : 'INACTIVE'} label={x.isActive ? tc('fields.active') : tc('fields.inactive')} />
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${x.name}`} onClick={() => setEditing(x)}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${tc('actions.delete')}: ${x.name}`}
                        onClick={async () => {
                          if (await confirm({ danger: true, body: t('leave.deleteTypeBody', { name: x.name }) })) remove.mutate(x.id);
                        }}
                      >
                        <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfigFormSheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        formId="leave-type-form"
        title={current ? t('leave.editType') : t('leave.newType')}
        fields={fields}
        initial={initial}
        onSubmit={(v) => save.mutateAsync({ id: current?.id, body: { name: str(v.name).trim(), code: str(v.code).trim(), defaultDaysPerYear: str(v.defaultDaysPerYear) || '0', carryOverMaxDays: str(v.carryOverMaxDays) || '0', isPaid: v.isPaid === true, requiresApproval: v.requiresApproval === true, isActive: v.isActive === true } })}
      />
    </div>
  );
}
