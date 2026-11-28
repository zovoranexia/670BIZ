'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { boKey, DataTable, EmptyState, ErrorState, FormSheet, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { ProjectFormSheet } from './projects-view';
import { TasksWorkspace } from './tasks-view';
import { ProjectTimeTable } from './timesheets-view';
import { Avatar, fieldErrors, MONEY_RE, nz, PersonSelect, trimDecimal, useDuration, useStatusLabel, type Person, type ProjectRow } from './work-common';
import { isDateString, todayIn } from './work-dates';

interface Milestone {
  id: string;
  name: string;
  description: string | null;
  dueDate: string | null;
  status: 'PENDING' | 'COMPLETED';
  billAmount: string | null;
  invoiceId: string | null;
  invoice?: { id: string; number: string; status: string } | null;
  completedAt: string | null;
  taskCount: number;
  doneTaskCount: number;
}
interface ProjectDetail extends ProjectRow {
  members: { id: string; userId: string; role: string; hourlyRate: string | null; user: Person }[];
  stats: {
    tasks: Record<string, number> & { total: number; overdue: number };
    progress: number;
    loggedMinutes: number;
    billableMinutes: number;
    billedMinutes: number;
    unratedMinutes: number;
    actualAmount: string;
    hoursUsedPct: number | null;
    amountUsedPct: number | null;
    invoicedTotal: string | null;
    invoicedCount: number | null;
  };
  upcomingMilestones: Milestone[];
}
interface InvoiceRow {
  id: string;
  number: string;
  status: string;
  issueDate: string;
  dueDate: string;
  currencyCode: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  contact: { id: string; name: string };
}

const MS_FORM = 'milestone-form';

function Bar({ pct, label, danger }: { pct: number; label: string; danger?: boolean }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(pct))}>
      <div className={danger ? 'h-full rounded-full bg-danger' : 'h-full rounded-full bg-brand-primary'} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ milestones
function MilestoneSheet({ open, onClose, projectId, milestone }: { open: boolean; onClose: () => void; projectId: string; milestone: Milestone | null }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const canInvoices = useCan('invoice:read');
  const invoices = useQuery({ queryKey: boKey('projects', 'invoices', projectId), queryFn: () => api<{ items: InvoiceRow[] }>(`/work/projects/${projectId}/invoices`), enabled: open && canInvoices });
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const editing = !!milestone;

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(160),
        description: z.string().trim().max(2000),
        dueDate: z.string().trim().refine((v) => !v || isDateString(v), tc('errors.invalidDate')),
        billAmount: z.string().trim().refine((v) => !v || MONEY_RE.test(v), tc('errors.invalidAmount')),
        invoiceId: z.string(),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({ name: milestone?.name ?? '', description: milestone?.description ?? '', dueDate: milestone?.dueDate ?? '', billAmount: milestone?.billAmount ? trimDecimal(milestone.billAmount) : '', invoiceId: milestone?.invoiceId ?? '' });
  const { register, handleSubmit, reset, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
      setServerErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, milestone?.id]);

  const save = useApiMutation<Record<string, unknown>>({
    resource: ['projects', 'calendar', 'tasks'],
    silentError: true,
    mutationFn: (body) => (editing ? api(`/work/projects/${projectId}/milestones/${milestone!.id}`, { method: 'PATCH', body }) : api(`/work/projects/${projectId}/milestones`, { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: onClose,
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    setServerErrors({});
    save.mutate({ name: v.name, description: nz(v.description), dueDate: nz(v.dueDate), billAmount: nz(v.billAmount), invoiceId: nz(v.invoiceId) }, {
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
      title={editing ? t('project.milestones.editTitle') : t('project.milestones.createTitle')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="submit" form={MS_FORM} size="sm" disabled={save.isPending}>{tc('actions.save')}</Button>
        </>
      }
    >
      <form id={MS_FORM} onSubmit={submit} noValidate className="space-y-4">
        {serverError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{serverError}</p> : null}
        <Field id="ms-name" label={t('project.milestones.name')} required error={err('name')}>{(a) => <Input {...a} {...register('name')} autoComplete="off" />}</Field>
        <Field id="ms-due" label={t('project.milestones.dueDate')} error={err('dueDate')}>{(a) => <Input {...a} {...register('dueDate')} type="date" />}</Field>
        <Field id="ms-amount" label={t('project.milestones.billAmount')} hint={t('project.milestones.billHint')} error={err('billAmount')}>{(a) => <Input {...a} {...register('billAmount')} inputMode="decimal" />}</Field>
        {canInvoices ? (
          <Field id="ms-invoice" label={t('project.milestones.invoice')} error={err('invoiceId')}>
            {(a) => (
              <Select {...a} {...register('invoiceId')}>
                <option value="">{t('common.none')}</option>
                {(invoices.data?.items ?? []).map((i) => (
                  <option key={i.id} value={i.id}>{i.number} - {formatMoney(i.total, i.currencyCode)}</option>
                ))}
                {milestone?.invoice && !(invoices.data?.items ?? []).some((i) => i.id === milestone.invoice!.id) ? <option value={milestone.invoice.id}>{milestone.invoice.number}</option> : null}
              </Select>
            )}
          </Field>
        ) : null}
        <Field id="ms-desc" label={t('project.milestones.description')} error={err('description')}>{(a) => <Textarea {...a} {...register('description')} className="min-h-[80px]" />}</Field>
      </form>
    </FormSheet>
  );
}

function MilestonesTab({ projectId, currency }: { projectId: string; currency: string }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canEdit = useCan('project:update');
  const canInvoice = useCan('invoice:read');
  const q = useQuery({ queryKey: boKey('projects', 'milestones', projectId), queryFn: () => api<{ items: Milestone[] }>(`/work/projects/${projectId}/milestones`) });
  const [sheet, setSheet] = useState<{ m: Milestone | null } | null>(null);
  const today = todayIn();
  const toggle = useApiMutation<Milestone>({
    resource: ['projects', 'calendar'],
    mutationFn: (m) => api(`/work/projects/${projectId}/milestones/${m.id}`, { method: 'PATCH', body: { status: m.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED' } }),
  });
  const remove = useApiMutation<Milestone>({ resource: ['projects', 'calendar', 'tasks'], mutationFn: (m) => api(`/work/projects/${projectId}/milestones/${m.id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data?.items ?? [];
  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setSheet({ m: null })}><Plus className="h-4 w-4" aria-hidden="true" />{t('project.milestones.new')}</Button>
        </div>
      ) : null}
      {q.isLoading ? <Skeleton className="h-24 w-full" /> : items.length === 0 ? (
        <EmptyState title={t('project.milestones.empty')}>{t('project.milestones.emptyBody')}</EmptyState>
      ) : (
        <ul className="space-y-2">
          {items.map((m) => {
            const late = m.status === 'PENDING' && !!m.dueDate && m.dueDate < today;
            return (
              <li key={m.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-3">
                <div className="min-w-0 flex-1">
                  <p className={m.status === 'COMPLETED' ? 'font-semibold text-muted-foreground line-through' : 'font-semibold'}>{m.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {m.dueDate ? <span className={late ? 'font-semibold text-danger' : ''}>{late ? `${t('tasks.overdue')}: ` : ''}{formatDate(m.dueDate, locale)}</span> : <span>{t('project.milestones.noDate')}</span>}
                    <span className="tabular">{t('project.milestones.tasks', { done: m.doneTaskCount, total: m.taskCount })}</span>
                    {m.billAmount ? <span className="tabular">{t('project.milestones.bill', { amount: formatMoney(m.billAmount, currency) })}</span> : null}
                    {m.invoice ? (canInvoice ? <Link href={`/app/sales/invoices/${m.invoice.id}`} className="font-semibold text-brand-primary hover:underline">{m.invoice.number}</Link> : <span>{m.invoice.number}</span>) : null}
                  </p>
                </div>
                <StatusBadge status={m.status} label={t(`status.milestone.${m.status}` as 'status.milestone.PENDING')} />
                {canEdit ? (
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => toggle.mutate(m)} disabled={toggle.isPending}>
                      {m.status === 'COMPLETED' ? <RotateCcw className="h-4 w-4" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                      {m.status === 'COMPLETED' ? t('project.milestones.reopen') : t('project.milestones.complete')}
                    </Button>
                    <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`${tc('actions.edit')}: ${m.name}`} onClick={() => setSheet({ m })}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
                    <Button size="icon" variant="ghost" className="h-9 w-9 text-danger" aria-label={`${tc('actions.delete')}: ${m.name}`} onClick={async () => { if (await confirm({ danger: true, title: t('project.milestones.deleteTitle'), body: t('project.milestones.deleteBody') })) remove.mutate(m); }}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <MilestoneSheet open={sheet !== null} onClose={() => setSheet(null)} projectId={projectId} milestone={sheet?.m ?? null} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ members
function MembersCard({ project }: { project: ProjectDetail }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const canEdit = useCan('project:update');
  const confirm = useConfirm();
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState('member');
  const [rate, setRate] = useState('');
  const errorMessage = useErrorMessage();
  const [error, setError] = useState<string | null>(null);
  const add = useApiMutation<void>({
    resource: 'projects',
    silentError: true,
    mutationFn: () => api(`/work/projects/${project.id}/members`, { method: 'POST', body: { userId, role, hourlyRate: rate.trim() || null } }),
    successMessage: tc('toast.created'),
    onSuccess: () => (setUserId(''), setRate(''), setError(null)),
  });
  const remove = useApiMutation<string>({ resource: 'projects', mutationFn: (uid) => api(`/work/projects/${project.id}/members/${uid}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });
  const rateOk = !rate.trim() || MONEY_RE.test(rate.trim());

  return (
    <Card>
      <CardHeader className="p-4 pb-2"><CardTitle className="text-base">{t('project.members.title')}</CardTitle></CardHeader>
      <CardContent className="p-4 pt-2">
        <ul className="divide-y divide-border">
          {project.members.map((m) => (
            <li key={m.id} className="flex items-center gap-2 py-2 text-sm">
              <Avatar person={m.user} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{m.user.name}</p>
                <p className="text-xs text-muted-foreground">{t(`project.members.roles.${m.role}` as 'project.members.roles.member')}{m.hourlyRate ? ` - ${formatMoney(m.hourlyRate, project.currencyCode ?? 'USD')}/h` : ''}</p>
              </div>
              {canEdit && m.userId !== project.managerId ? (
                <Button size="icon" variant="ghost" className="h-8 w-8 text-danger" aria-label={`${tc('actions.remove')}: ${m.user.name}`} onClick={async () => { if (await confirm({ danger: true, title: t('project.members.removeTitle'), body: t('project.members.removeBody'), confirmLabel: tc('actions.remove') })) remove.mutate(m.userId); }}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {canEdit ? (
          <form
            className="mt-3 grid gap-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!userId || !rateOk) return;
              add.mutate(undefined, { onError: (er) => setError(errorMessage(er)) });
            }}
          >
            <div className="sm:col-span-2">
              <label htmlFor="pm-user" className="mb-1 block text-xs font-medium text-muted-foreground">{t('project.members.person')}</label>
              <PersonSelect id="pm-user" value={userId} onChange={setUserId} emptyLabel={t('project.members.pick')} className="h-10" />
            </div>
            <div>
              <label htmlFor="pm-role" className="mb-1 block text-xs font-medium text-muted-foreground">{t('project.members.role')}</label>
              <Select id="pm-role" value={role} onChange={(e) => setRole(e.target.value)} className="h-10">
                {['manager', 'member', 'viewer'].map((r) => <option key={r} value={r}>{t(`project.members.roles.${r}` as 'project.members.roles.member')}</option>)}
              </Select>
            </div>
            <div>
              <label htmlFor="pm-rate" className="mb-1 block text-xs font-medium text-muted-foreground">{t('project.members.rate')}</label>
              <Input id="pm-rate" value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" aria-invalid={!rateOk} className="h-10" />
            </div>
            {error ? <p role="alert" className="text-xs font-medium text-danger sm:col-span-2">{error}</p> : null}
            <Button type="submit" size="sm" variant="outline" className="sm:col-span-2" disabled={!userId || !rateOk || add.isPending}><Plus className="h-4 w-4" aria-hidden="true" />{t('project.members.add')}</Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ tabs
function Overview({ p }: { p: ProjectDetail }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const duration = useDuration();
  const cur = p.currencyCode ?? 'USD';
  const s = p.stats;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={t('project.overview.progress')} value={`${s.progress}%`} hint={t('project.overview.tasksDone', { done: s.tasks.DONE ?? 0, total: s.tasks.total })} />
          <StatCard label={t('project.overview.overdue')} value={String(s.tasks.overdue)} tone={s.tasks.overdue ? 'danger' : 'default'} />
          <StatCard label={t('project.overview.logged')} value={duration(s.loggedMinutes)} hint={t('project.overview.billableOf', { billable: duration(s.billableMinutes) })} />
          <StatCard label={t('project.overview.value')} value={formatMoney(s.actualAmount, cur)} hint={s.invoicedTotal !== null ? t('project.overview.invoiced', { amount: formatMoney(s.invoicedTotal, cur) }) : undefined} />
        </div>

        <Card>
          <CardHeader className="p-4 pb-2"><CardTitle className="text-base">{t('project.overview.budget')}</CardTitle></CardHeader>
          <CardContent className="space-y-4 p-4 pt-2">
            {p.budgetHours ? (
              <div>
                <div className="mb-1 flex justify-between text-sm"><span>{t('project.overview.budgetHours')}</span><span className="tabular text-muted-foreground">{duration(s.loggedMinutes)} / {duration(Math.round(Number(p.budgetHours) * 60))}</span></div>
                <Bar pct={s.hoursUsedPct ?? 0} label={t('project.overview.budgetHours')} danger={(s.hoursUsedPct ?? 0) > 100} />
                <p className="mt-1 text-xs text-muted-foreground">{t('project.overview.used', { pct: s.hoursUsedPct ?? 0 })}</p>
              </div>
            ) : null}
            {p.budgetAmount ? (
              <div>
                <div className="mb-1 flex justify-between text-sm"><span>{t('project.overview.budgetAmount')}</span><span className="tabular text-muted-foreground">{formatMoney(s.actualAmount, cur)} / {formatMoney(p.budgetAmount, cur)}</span></div>
                <Bar pct={s.amountUsedPct ?? 0} label={t('project.overview.budgetAmount')} danger={(s.amountUsedPct ?? 0) > 100} />
                <p className="mt-1 text-xs text-muted-foreground">{t('project.overview.used', { pct: s.amountUsedPct ?? 0 })}</p>
              </div>
            ) : null}
            {!p.budgetHours && !p.budgetAmount ? <p className="text-sm text-muted-foreground">{t('project.overview.noBudget')}</p> : null}
            {s.unratedMinutes > 0 ? <p className="text-xs text-warning">{t('project.overview.unrated', { duration: duration(s.unratedMinutes) })}</p> : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-4 pb-2"><CardTitle className="text-base">{t('project.overview.upcoming')}</CardTitle></CardHeader>
          <CardContent className="p-4 pt-2">
            {p.upcomingMilestones.length === 0 ? <p className="text-sm text-muted-foreground">{t('project.overview.noMilestones')}</p> : (
              <ul className="space-y-2 text-sm">
                {p.upcomingMilestones.map((m) => (
                  <li key={m.id} className="flex justify-between gap-3"><span className="truncate font-medium">{m.name}</span><span className="tabular text-muted-foreground">{m.dueDate ? formatDate(m.dueDate, locale) : '-'}</span></li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4">
        <Card>
          <CardHeader className="p-4 pb-2"><CardTitle className="text-base">{t('project.overview.details')}</CardTitle></CardHeader>
          <CardContent className="p-4 pt-2">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.cols.customer')}</dt><dd className="text-right font-medium">{p.contact ? <Link href={`/app/crm/contacts/${p.contact.id}`} className="hover:text-brand-primary hover:underline">{p.contact.name}</Link> : '-'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.form.manager')}</dt><dd className="text-right font-medium">{p.manager?.name ?? '-'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.cols.billing')}</dt><dd className="text-right font-medium">{t(`billing.${p.billingType}` as 'billing.FIXED_PRICE')}</dd></div>
              {p.fixedPrice ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.form.fixedPrice')}</dt><dd className="tabular text-right font-medium">{formatMoney(p.fixedPrice, cur)}</dd></div> : null}
              {p.hourlyRate ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.form.hourlyRate')}</dt><dd className="tabular text-right font-medium">{formatMoney(p.hourlyRate, cur)}</dd></div> : null}
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.form.startDate')}</dt><dd className="text-right font-medium">{p.startDate ? formatDate(p.startDate, locale) : '-'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t('projects.form.endDate')}</dt><dd className="text-right font-medium">{p.endDate ? formatDate(p.endDate, locale) : '-'}</dd></div>
            </dl>
            {p.description ? <p className="mt-3 whitespace-pre-wrap border-t border-border pt-3 text-sm text-muted-foreground">{p.description}</p> : null}
          </CardContent>
        </Card>
        <MembersCard project={p} />
      </div>
    </div>
  );
}

function InvoicesTab({ projectId }: { projectId: string }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const q = useQuery({ queryKey: boKey('projects', 'invoices', projectId), queryFn: () => api<{ items: InvoiceRow[] }>(`/work/projects/${projectId}/invoices`) });
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <Skeleton className="h-24 w-full" />;
  const items = q.data?.items ?? [];
  if (!items.length) return <EmptyState title={t('project.invoices.empty')}>{t('project.invoices.emptyBody')}</EmptyState>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full min-w-[32rem] text-sm">
        <caption className="sr-only">{t('project.tabs.invoices')}</caption>
        <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('project.invoices.number')}</th>
            <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('project.invoices.status')}</th>
            <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('project.invoices.date')}</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('project.invoices.total')}</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('project.invoices.balance')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {items.map((i) => (
            <tr key={i.id}>
              <td className="px-3 py-2.5"><RowLink href={`/app/sales/invoices/${i.id}`}>{i.number}</RowLink></td>
              <td className="px-3 py-2.5"><Badge tone={i.status === 'PAID' ? 'success' : i.status === 'OVERDUE' || i.status === 'VOID' ? 'danger' : i.status === 'DRAFT' ? 'neutral' : 'info'}>{i.status}</Badge></td>
              <td className="px-3 py-2.5">{formatDate(i.issueDate, locale)}</td>
              <td className="tabular px-3 py-2.5 text-right">{formatMoney(i.total, i.currencyCode)}</td>
              <td className="tabular px-3 py-2.5 text-right">{formatMoney(i.balanceDue, i.currencyCode)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ContractsTab({ projectId }: { projectId: string }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const statusLabel = useStatusLabel('contract');
  const ls = useListState({});
  const list = useList<{ id: string; number: string; title: string; status: string; value: string | null; currencyCode: string | null; endDate: string | null }>('contracts', '/work/contracts', { ...ls.params, projectId });
  const cols: Column<{ id: string; number: string; title: string; status: string; value: string | null; currencyCode: string | null; endDate: string | null }>[] = [
    { key: 'number', header: t('contracts.cols.number'), cell: (c) => <RowLink href={`/app/work/contracts?open=${c.id}`}>{c.number}</RowLink> },
    { key: 'title', header: t('contracts.cols.title'), cell: (c) => c.title },
    { key: 'status', header: t('contracts.cols.status'), cell: (c) => <StatusBadge status={c.status} label={statusLabel(c.status)} /> },
    { key: 'value', header: t('contracts.cols.value'), align: 'right', hideBelow: 'sm', cell: (c) => (c.value ? formatMoney(c.value, c.currencyCode ?? 'USD') : '-') },
    { key: 'end', header: t('contracts.cols.endDate'), hideBelow: 'md', cell: (c) => (c.endDate ? formatDate(c.endDate, locale) : '-') },
  ];
  return <DataTable caption={t('project.tabs.contracts')} columns={cols} data={list.data} loading={list.isLoading} fetching={list.isFetching} error={list.error} onRetry={() => void list.refetch()} rowKey={(c) => c.id} onPage={ls.setPage} onPageSize={ls.setPageSize} emptyTitle={t('project.contracts.empty')} />;
}

function ActivityTab({ projectId }: { projectId: string }) {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const q = useQuery({ queryKey: boKey('projects', 'activity', projectId), queryFn: () => api<{ items: { id: string; action: string; entityType: string | null; createdAt: string; user: string | null }[] }>(`/work/projects/${projectId}/activity`) });
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <Skeleton className="h-24 w-full" />;
  const items = q.data?.items ?? [];
  if (!items.length) return <EmptyState title={t('project.activity.empty')} />;
  return (
    <ol className="space-y-2">
      {items.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <code className="rounded bg-surface-sunken px-1.5 py-0.5 text-xs">{a.action}</code>
          <span className="text-muted-foreground">{a.user ?? t('project.activity.system')}</span>
          <time className="ml-auto text-xs text-muted-foreground" dateTime={a.createdAt}>{formatDateTime(a.createdAt, locale)}</time>
        </li>
      ))}
    </ol>
  );
}

// ------------------------------------------------------------------------------------------------ page
export function ProjectDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const confirm = useConfirm();
  const statusLabel = useStatusLabel('project');
  const canUpdate = useCan('project:update');
  const canDelete = useCan('project:delete');
  const canContracts = useCan('contract:read');
  const canInvoices = useCan('invoice:read');
  const canTime = useCan('timesheet:read');
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState('overview');
  const q = useResource<ProjectDetail>('projects', `/work/projects/${id}`);

  const archive = useApiMutation<boolean>({ resource: 'projects', mutationFn: (isArchived) => api(`/work/projects/${id}`, { method: 'PATCH', body: { isArchived } }), successMessage: tc('toast.updated') });
  const remove = useApiMutation<void>({ resource: ['projects', 'tasks'], mutationFn: () => api(`/work/projects/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: () => router.push('/app/work/projects') });

  if (q.isLoading) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-9 w-72" /><Skeleton className="h-40 w-full" /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;

  return (
    <>
      <PageHeader
        title={`${p.name}`}
        subtitle={`${p.code}${p.contact ? ` - ${p.contact.name}` : ''}`}
        actions={
          <>
            <StatusBadge status={p.status} label={statusLabel(p.status)} />
            {p.isArchived ? <Badge tone="neutral">{t('projects.archived')}</Badge> : null}
            <Link href="/app/work/projects" className="text-sm font-semibold text-brand-primary hover:underline">{t('project.back')}</Link>
            {canUpdate ? <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{tc('actions.edit')}</Button> : null}
            {canUpdate ? <Button size="sm" variant="outline" onClick={() => archive.mutate(!p.isArchived)} disabled={archive.isPending}>{p.isArchived ? t('projects.unarchive') : t('projects.archive')}</Button> : null}
            {canDelete ? <Button size="sm" variant="ghost" className="text-danger" onClick={async () => { if (await confirm({ danger: true, title: t('projects.deleteTitle'), body: t('projects.deleteBody') })) remove.mutate(); }}>{tc('actions.delete')}</Button> : null}
          </>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="overview">{t('project.tabs.overview')}</TabsTrigger>
            <TabsTrigger value="tasks">{t('project.tabs.tasks')}</TabsTrigger>
            <TabsTrigger value="milestones">{t('project.tabs.milestones')}</TabsTrigger>
            {canTime ? <TabsTrigger value="time">{t('project.tabs.time')}</TabsTrigger> : null}
            {canContracts ? <TabsTrigger value="contracts">{t('project.tabs.contracts')}</TabsTrigger> : null}
            {canInvoices ? <TabsTrigger value="invoices">{t('project.tabs.invoices')}</TabsTrigger> : null}
            <TabsTrigger value="activity">{t('project.tabs.activity')}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview"><Overview p={p} /></TabsContent>
        <TabsContent value="tasks">{tab === 'tasks' ? <TasksWorkspace projectId={id} /> : null}</TabsContent>
        <TabsContent value="milestones">{tab === 'milestones' ? <MilestonesTab projectId={id} currency={p.currencyCode ?? 'USD'} /> : null}</TabsContent>
        {canTime ? <TabsContent value="time">{tab === 'time' ? <ProjectTimeTable projectId={id} /> : null}</TabsContent> : null}
        {canContracts ? <TabsContent value="contracts">{tab === 'contracts' ? <ContractsTab projectId={id} /> : null}</TabsContent> : null}
        {canInvoices ? <TabsContent value="invoices">{tab === 'invoices' ? <InvoicesTab projectId={id} /> : null}</TabsContent> : null}
        <TabsContent value="activity">{tab === 'activity' ? <ActivityTab projectId={id} /> : null}</TabsContent>
      </Tabs>
      <ProjectFormSheet open={editing} onOpenChange={setEditing} project={p} />
    </>
  );
}
