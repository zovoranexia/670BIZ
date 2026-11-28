'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { MoreHorizontal, Plus } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, RowLink, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { BILLING_TYPES, fieldErrors, MONEY_RE, nz, PersonSelect, PROJECT_STATUSES, trimDecimal, useCustomerOptions, useDuration, useStatusLabel, type ProjectRow } from './work-common';
import { isDateString } from './work-dates';

const FORM_ID = 'project-form';

// ------------------------------------------------------------------------------------------------ form
export function ProjectFormSheet({ open, onOpenChange, project, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; project?: ProjectRow | null; onSaved?: (p: ProjectRow) => void }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const statusLabel = useStatusLabel('project');
  const customers = useCustomerOptions();
  const editing = !!project;
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const amount = z.string().trim().refine((v) => !v || MONEY_RE.test(v), tc('errors.invalidAmount'));
    const date = z.string().trim().refine((v) => !v || isDateString(v), tc('errors.invalidDate'));
    return z
      .object({
        code: z.string().trim().max(24).refine((v) => !v || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v), t('projects.form.errors.code')),
        name: z.string().trim().min(1, req).max(160),
        description: z.string().trim().max(5000),
        contactId: z.string(),
        status: z.enum(PROJECT_STATUSES),
        billingType: z.enum(BILLING_TYPES),
        fixedPrice: amount,
        hourlyRate: amount,
        budgetHours: amount,
        budgetAmount: amount,
        currencyCode: z.string().trim().refine((v) => !v || /^[A-Za-z]{3}$/.test(v), t('projects.form.errors.currency')),
        startDate: date,
        endDate: date,
        managerId: z.string(),
        color: z.string(),
      })
      .refine((v) => v.billingType !== 'FIXED_PRICE' || !!v.fixedPrice, { message: req, path: ['fixedPrice'] })
      .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { message: t('projects.form.errors.dates'), path: ['endDate'] });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const initial = (p?: ProjectRow | null): Values => ({
    code: p?.code ?? '',
    name: p?.name ?? '',
    description: p?.description ?? '',
    contactId: p?.contactId ?? '',
    status: p?.status ?? 'PLANNING',
    billingType: p?.billingType ?? 'NON_BILLABLE',
    fixedPrice: p?.fixedPrice ? trimDecimal(p.fixedPrice) : '',
    hourlyRate: p?.hourlyRate ? trimDecimal(p.hourlyRate) : '',
    budgetHours: p?.budgetHours ? trimDecimal(p.budgetHours) : '',
    budgetAmount: p?.budgetAmount ? trimDecimal(p.budgetAmount) : '',
    currencyCode: p?.currencyCode ?? '',
    startDate: p?.startDate ?? '',
    endDate: p?.endDate ?? '',
    managerId: p?.managerId ?? '',
    color: p?.color ?? '',
  });

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(project), mode: 'onBlur' });
  const { register, handleSubmit, reset, watch, setValue, formState } = form;
  const billing = watch('billingType');

  useEffect(() => {
    if (open) {
      reset(initial(project));
      setServerErrors({});
      setServerError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project]);

  const save = useApiMutation<Record<string, unknown>, ProjectRow>({
    resource: ['projects', 'tasks'],
    silentError: true,
    mutationFn: (body) => (editing ? api<ProjectRow>(`/work/projects/${project!.id}`, { method: 'PATCH', body }) : api<ProjectRow>('/work/projects', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: (p) => {
      onOpenChange(false);
      onSaved?.(p);
    },
  });

  const submit = handleSubmit((v) => {
    setServerErrors({});
    setServerError(null);
    const body: Record<string, unknown> = {
      name: v.name,
      description: nz(v.description),
      contactId: nz(v.contactId),
      status: v.status,
      billingType: v.billingType,
      fixedPrice: v.billingType === 'FIXED_PRICE' ? nz(v.fixedPrice) : null,
      hourlyRate: nz(v.hourlyRate),
      budgetHours: nz(v.budgetHours),
      budgetAmount: nz(v.budgetAmount),
      currencyCode: nz(v.currencyCode)?.toUpperCase() ?? null,
      startDate: nz(v.startDate),
      endDate: nz(v.endDate),
      managerId: nz(v.managerId),
      color: nz(v.color),
    };
    if (v.code.trim()) body.code = v.code.trim();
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
      onOpenChange={onOpenChange}
      title={editing ? t('projects.form.editTitle') : t('projects.form.createTitle')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger sm:col-span-2">
            {serverError}
          </p>
        ) : null}
        <Field id="pf-name" label={t('projects.form.name')} required error={err('name')} className="sm:col-span-2">
          {(a) => <Input {...a} {...register('name')} autoComplete="off" />}
        </Field>
        <Field id="pf-code" label={t('projects.form.code')} hint={t('projects.form.codeHint')} optionalText={tc('fields.none')} error={err('code')}>
          {(a) => <Input {...a} {...register('code')} autoComplete="off" disabled={false} className="uppercase" />}
        </Field>
        <Field id="pf-customer" label={t('projects.form.customer')} error={err('contactId')}>
          {(a) => (
            <Select {...a} {...register('contactId')}>
              <option value="">{t('common.noCustomer')}</option>
              {(customers.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              {project?.contact && !(customers.data?.items ?? []).some((c) => c.id === project.contact!.id) ? <option value={project.contact.id}>{project.contact.name}</option> : null}
            </Select>
          )}
        </Field>
        <Field id="pf-status" label={t('projects.form.status')} error={err('status')}>
          {(a) => (
            <Select {...a} {...register('status')}>
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="pf-manager" label={t('projects.form.manager')} error={err('managerId')}>
          {(a) => <PersonSelect {...a} value={watch('managerId')} onChange={(v) => setValue('managerId', v, { shouldDirty: true })} emptyLabel={t('common.none')} />}
        </Field>
        <Field id="pf-billing" label={t('projects.form.billingType')} error={err('billingType')}>
          {(a) => (
            <Select {...a} {...register('billingType')}>
              {BILLING_TYPES.map((b) => (
                <option key={b} value={b}>
                  {t(`billing.${b}` as 'billing.FIXED_PRICE')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="pf-currency" label={t('projects.form.currency')} hint={t('projects.form.currencyHint')} optionalText={tc('fields.none')} error={err('currencyCode')}>
          {(a) => <Input {...a} {...register('currencyCode')} maxLength={3} className="uppercase" />}
        </Field>
        {billing === 'FIXED_PRICE' ? (
          <Field id="pf-fixed" label={t('projects.form.fixedPrice')} required error={err('fixedPrice')}>
            {(a) => <Input {...a} {...register('fixedPrice')} inputMode="decimal" />}
          </Field>
        ) : null}
        {billing === 'TIME_AND_MATERIAL' ? (
          <Field id="pf-rate" label={t('projects.form.hourlyRate')} error={err('hourlyRate')}>
            {(a) => <Input {...a} {...register('hourlyRate')} inputMode="decimal" />}
          </Field>
        ) : null}
        <Field id="pf-bh" label={t('projects.form.budgetHours')} error={err('budgetHours')}>
          {(a) => <Input {...a} {...register('budgetHours')} inputMode="decimal" />}
        </Field>
        <Field id="pf-ba" label={t('projects.form.budgetAmount')} error={err('budgetAmount')}>
          {(a) => <Input {...a} {...register('budgetAmount')} inputMode="decimal" />}
        </Field>
        <Field id="pf-start" label={t('projects.form.startDate')} error={err('startDate')}>
          {(a) => <Input {...a} {...register('startDate')} type="date" />}
        </Field>
        <Field id="pf-end" label={t('projects.form.endDate')} error={err('endDate')}>
          {(a) => <Input {...a} {...register('endDate')} type="date" />}
        </Field>
        <Field id="pf-color" label={t('projects.form.color')} error={err('color')}>
          {(a) => <Input {...a} {...register('color')} type="color" className="h-11 w-24 p-1" value={watch('color') || '#2563eb'} />}
        </Field>
        <Field id="pf-desc" label={t('projects.form.description')} error={err('description')} className="sm:col-span-2">
          {(a) => <Textarea {...a} {...register('description')} />}
        </Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ list
export function ProjectsView() {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const statusLabel = useStatusLabel('project');
  const duration = useDuration();
  const canCreate = useCan('project:create');
  const canUpdate = useCan('project:update');
  const canDelete = useCan('project:delete');
  const ls = useListState({ status: '', billingType: '', archived: 'false' });
  const list = useList<ProjectRow>('projects', '/work/projects', ls.params);
  const [editing, setEditing] = useState<ProjectRow | null>(null);
  const [creating, setCreating] = useState(false);

  const archive = useApiMutation<{ p: ProjectRow; archived: boolean }>({
    resource: 'projects',
    mutationFn: ({ p, archived }) => api(`/work/projects/${p.id}`, { method: 'PATCH', body: { isArchived: archived } }),
    successMessage: tc('toast.updated'),
  });
  const remove = useApiMutation<ProjectRow>({ resource: ['projects', 'tasks'], mutationFn: (p) => api(`/work/projects/${p.id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const cols: Column<ProjectRow>[] = [
    {
      key: 'code',
      header: t('projects.cols.project'),
      sortable: true,
      cell: (p) => (
        <div className="min-w-0">
          <RowLink href={`/app/work/projects/${p.id}`}>{p.name}</RowLink>
          <p className="text-xs text-muted-foreground">
            <span className="tabular">{p.code}</span>
            {p.isArchived ? <span> - {t('projects.archived')}</span> : null}
          </p>
        </div>
      ),
    },
    { key: 'customer', header: t('projects.cols.customer'), hideBelow: 'md', cell: (p) => p.contact?.name ?? <span className="text-muted-foreground">-</span> },
    { key: 'status', header: t('projects.cols.status'), sortable: true, cell: (p) => <StatusBadge status={p.status} label={statusLabel(p.status)} /> },
    { key: 'billing', header: t('projects.cols.billing'), hideBelow: 'lg', cell: (p) => t(`billing.${p.billingType}` as 'billing.FIXED_PRICE') },
    {
      key: 'progress',
      header: t('projects.cols.progress'),
      hideBelow: 'sm',
      cell: (p) => (
        <div className="w-28">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.progress ?? 0} aria-label={t('projects.cols.progress')}>
            <div className="h-full rounded-full bg-brand-primary" style={{ width: `${p.progress ?? 0}%` }} />
          </div>
          <p className="tabular mt-1 text-xs text-muted-foreground">{t('projects.tasksDone', { done: p.taskDone ?? 0, total: p.taskTotal ?? 0 })}</p>
        </div>
      ),
    },
    { key: 'logged', header: t('projects.cols.logged'), hideBelow: 'lg', align: 'right', cell: (p) => <span className="tabular">{duration(p.loggedMinutes ?? 0)}</span> },
    { key: 'endDate', header: t('projects.cols.endDate'), sortable: true, hideBelow: 'lg', cell: (p) => (p.endDate ? formatDate(p.endDate, locale) : '-') },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (p) =>
        canUpdate || canDelete ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`${tc('actions.actions')}: ${p.name}`} onClick={(e) => e.stopPropagation()}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              {canUpdate ? <DropdownMenuItem onSelect={() => setEditing(p)}>{tc('actions.edit')}</DropdownMenuItem> : null}
              {canUpdate ? <DropdownMenuItem onSelect={() => archive.mutate({ p, archived: !p.isArchived })}>{p.isArchived ? t('projects.unarchive') : t('projects.archive')}</DropdownMenuItem> : null}
              {canDelete ? (
                <DropdownMenuItem
                  className="text-danger"
                  onSelect={async () => {
                    if (await confirm({ danger: true, title: t('projects.deleteTitle'), body: t('projects.deleteBody') })) remove.mutate(p);
                  }}
                >
                  {tc('actions.delete')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        title={t('projects.title')}
        subtitle={t('projects.subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('projects.new')}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('projects.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(p) => p.id}
        rowHref={(p) => `/app/work/projects/${p.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('projects.search')}
        sort={ls.sort}
        onSort={ls.toggleSort}
        emptyTitle={t('projects.empty')}
        emptyBody={t('projects.emptyBody')}
        emptyAction={
          canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              {t('projects.new')}
            </Button>
          ) : undefined
        }
        toolbar={
          <>
            <Select aria-label={t('projects.cols.status')} className="h-9 w-auto" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{tc('fields.all')}</option>
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('projects.cols.billing')} className="h-9 w-auto" value={ls.filters.billingType} onChange={(e) => ls.setFilters({ billingType: e.target.value })}>
              <option value="">{t('projects.allBilling')}</option>
              {BILLING_TYPES.map((b) => (
                <option key={b} value={b}>
                  {t(`billing.${b}` as 'billing.FIXED_PRICE')}
                </option>
              ))}
            </Select>
            <Select aria-label={t('projects.archivedFilter')} className="h-9 w-auto" value={ls.filters.archived} onChange={(e) => ls.setFilters({ archived: e.target.value })}>
              <option value="false">{t('projects.showActive')}</option>
              <option value="true">{t('projects.showArchived')}</option>
              <option value="all">{t('projects.showAll')}</option>
            </Select>
          </>
        }
      />
      <ProjectFormSheet open={creating || !!editing} onOpenChange={(o) => (o ? undefined : (setCreating(false), setEditing(null)))} project={editing} />
    </>
  );
}
