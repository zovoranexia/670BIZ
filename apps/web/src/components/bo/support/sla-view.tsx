'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { Can, DataTable, FormSheet, PageHeader, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { fieldErrors, formatDuration, PRIORITIES, PriorityBadge, usePriorityLabel, type Priority } from './support-shared';

interface SlaPolicy {
  id: string;
  name: string;
  priority: Priority;
  firstResponseMinutes: number;
  resolutionMinutes: number;
  businessHoursOnly: boolean;
  isActive: boolean;
  _count?: { tickets: number };
}
interface SlaList {
  items: SlaPolicy[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  businessHours?: { days: number[]; start: string; end: string; timezone: string };
}

const FORM_ID = 'sla-form';
const minutesLabel = (m: number, locale: string) => formatDuration(m * 60_000, locale);

export function SlaView() {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canManage = useCan('sla_policy:manage');
  const ls = useListState({});
  const list = useList<SlaPolicy>('sla', '/support/sla', ls.params);
  const [editing, setEditing] = useState<SlaPolicy | null>(null);
  const [open, setOpen] = useState(false);
  const bh = (list.data as SlaList | undefined)?.businessHours;

  const remove = useApiMutation<string>({ resource: 'sla', mutationFn: (id) => api(`/support/sla/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });
  const sweep = useApiMutation<void, { backfilled: number; flagged: number }>({
    resource: 'tickets',
    silentError: true,
    mutationFn: () => api('/support/sla/sweep', { method: 'POST', body: {} }),
    onSuccess: (r) => toast.success(t('sla.sweepDone', { flagged: r.flagged, backfilled: r.backfilled })),
  });

  const cols = useMemo<Column<SlaPolicy>[]>(
    () => [
      { key: 'priority', header: t('columns.priority'), cell: (r) => <PriorityBadge priority={r.priority} /> },
      { key: 'name', header: tc('fields.name'), cell: (r) => <span className="font-medium">{r.name}</span> },
      { key: 'firstResponse', header: t('sla.firstResponse'), cell: (r) => <span className="tabular">{minutesLabel(r.firstResponseMinutes, locale)}</span> },
      { key: 'resolution', header: t('sla.resolution'), cell: (r) => <span className="tabular">{minutesLabel(r.resolutionMinutes, locale)}</span> },
      { key: 'hours', header: t('sla.clock'), hideBelow: 'md', cell: (r) => (r.businessHoursOnly ? t('sla.businessHours') : t('sla.calendarHours')) },
      { key: 'status', header: tc('fields.status'), hideBelow: 'sm', cell: (r) => <StatusBadge status={r.isActive ? 'ACTIVE' : 'INACTIVE'} label={r.isActive ? tc('fields.active') : tc('fields.inactive')} /> },
      { key: 'tickets', header: t('sla.tickets'), hideBelow: 'lg', align: 'right', cell: (r) => <span className="tabular">{r._count?.tickets ?? 0}</span> },
      {
        key: 'actions',
        header: tc('actions.actions'),
        align: 'right',
        cell: (r) =>
          canManage ? (
            <div className="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0"
                aria-label={`${tc('actions.edit')}: ${r.name}`}
                onClick={() => {
                  setEditing(r);
                  setOpen(true);
                }}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-danger"
                aria-label={`${tc('actions.delete')}: ${r.name}`}
                onClick={async () => {
                  if (await confirm({ danger: true, body: t('sla.deleteBody') })) remove.mutate(r.id, { onError: (e) => toast.error(errorMessage(e)) });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : null,
      },
    ],
    [t, tc, locale, canManage, confirm, remove, toast, errorMessage],
  );

  return (
    <>
      <PageHeader
        title={t('sla.pageTitle')}
        subtitle={t('sla.pageSubtitle')}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/app/support/tickets">{t('title')}</Link>
            </Button>
            <Can permission="sla_policy:manage">
              <Button variant="outline" size="sm" onClick={() => sweep.mutate()} disabled={sweep.isPending}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t('sla.sweep')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setEditing(null);
                  setOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('sla.new')}
              </Button>
            </Can>
          </>
        }
      />
      {bh ? (
        <p className="mb-3 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-muted-foreground">
          {t('sla.hoursNote', { days: bh.days.map((d) => t(`sla.day.${d}` as 'sla.day.0')).join(', '), start: bh.start, end: bh.end, tz: bh.timezone })}
        </p>
      ) : null}
      <DataTable
        caption={t('sla.pageTitle')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        emptyTitle={t('sla.empty')}
        emptyBody={t('sla.emptyBody')}
      />
      <SlaFormSheet open={open} onOpenChange={setOpen} policy={editing} />
    </>
  );
}

function SlaFormSheet({ open, onOpenChange, policy }: { open: boolean; onOpenChange: (o: boolean) => void; policy: SlaPolicy | null }) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const priorityLabel = usePriorityLabel();
  const errorMessage = useErrorMessage();
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const mins = z.coerce.number({ message: tc('errors.invalidNumber') }).int(tc('errors.invalidNumber')).min(1, t('sla.errors.minutes')).max(525_600, t('sla.errors.minutes'));
    return z
      .object({
        name: z.string().trim().min(2, tc('errors.required')).max(80),
        priority: z.enum(PRIORITIES),
        firstResponseMinutes: mins,
        resolutionMinutes: mins,
        businessHoursOnly: z.boolean(),
        isActive: z.boolean(),
      })
      .refine((v) => v.resolutionMinutes >= v.firstResponseMinutes, { message: t('sla.errors.order'), path: ['resolutionMinutes'] });
  }, [t, tc]);
  type In = z.input<typeof schema>;
  type Out = z.output<typeof schema>;

  const initial = (): In => ({
    name: policy?.name ?? '',
    priority: policy?.priority ?? 'MEDIUM',
    firstResponseMinutes: policy?.firstResponseMinutes ?? 480,
    resolutionMinutes: policy?.resolutionMinutes ?? 2880,
    businessHoursOnly: policy?.businessHoursOnly ?? false,
    isActive: policy?.isActive ?? true,
  });
  const form = useForm<In, unknown, Out>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { register, handleSubmit, reset, setValue, setError, watch, formState } = form;
  const { errors } = formState;
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
    }
  }, [open, policy?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const first = Number(watch('firstResponseMinutes'));
  const resolution = Number(watch('resolutionMinutes'));
  const hint = (n: number) => (Number.isFinite(n) && n > 0 ? `= ${formatDuration(n * 60_000, locale)}` : undefined);

  const save = useApiMutation<Out>({
    resource: ['sla', 'tickets'],
    silentError: true,
    successMessage: policy ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => (policy ? api(`/support/sla/${policy.id}`, { method: 'PATCH', body: v }) : api('/support/sla', { method: 'POST', body: v })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    save.mutate(v, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const keys = Object.keys(fe);
        if (keys.length) keys.forEach((k) => setError(k as keyof In, { message: fe[k] }));
        else setServerError(errorMessage(e));
      },
    });
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={policy ? t('sla.editTitle') : t('sla.new')}
      description={t('sla.formDescription')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="sla-name" label={tc('fields.name')} required error={errors.name?.message}>
          {(aria) => <Input {...aria} maxLength={80} {...register('name')} />}
        </Field>
        <Field id="sla-priority" label={t('fields.priority')} error={errors.priority?.message} hint={t('sla.priorityHint')}>
          {(aria) => (
            <Select {...aria} {...register('priority')}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {priorityLabel(p)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="sla-first" label={t('sla.firstResponseMinutes')} required error={errors.firstResponseMinutes?.message} hint={hint(first)}>
          {(aria) => <Input {...aria} type="number" inputMode="numeric" min={1} {...register('firstResponseMinutes')} />}
        </Field>
        <Field id="sla-resolution" label={t('sla.resolutionMinutes')} required error={errors.resolutionMinutes?.message} hint={hint(resolution)}>
          {(aria) => <Input {...aria} type="number" inputMode="numeric" min={1} {...register('resolutionMinutes')} />}
        </Field>
        <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
          <div>
            <label htmlFor="sla-bh" className="text-sm font-medium">
              {t('sla.businessHoursOnly')}
            </label>
            <p className="text-xs text-muted-foreground">{t('sla.businessHoursHint')}</p>
          </div>
          <Switch id="sla-bh" checked={watch('businessHoursOnly')} onCheckedChange={(v) => setValue('businessHoursOnly', v)} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
          <label htmlFor="sla-active" className="text-sm font-medium">
            {tc('fields.active')}
          </label>
          <Switch id="sla-active" checked={watch('isActive')} onCheckedChange={(v) => setValue('isActive', v)} />
        </div>
        <p className="text-xs text-muted-foreground">{t('sla.appliesNote')}</p>
      </form>
    </FormSheet>
  );
}
