'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { z } from 'zod';
import { DataTable, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { fieldErrors, MONEY_RE, nz, ProjectSelect, trimDecimal, useCustomerOptions, useStatusLabel } from './work-common';
import { isDateString } from './work-dates';

const STATUSES = ['DRAFT', 'SENT', 'SIGNED', 'ACTIVE', 'EXPIRED', 'TERMINATED'] as const;
type Status = (typeof STATUSES)[number];

interface Contract {
  id: string;
  number: string;
  title: string;
  status: Status;
  contactId: string;
  projectId: string | null;
  body: string | null;
  value: string | null;
  currencyCode: string | null;
  startDate: string | null;
  endDate: string | null;
  renewalDate: string | null;
  autoRenew: boolean;
  signedAt: string | null;
  signedByName: string | null;
  daysToExpiry: number | null;
  expiringSoon: boolean;
  pastEnd: boolean;
  contact: { id: string; name: string };
  project: { id: string; code: string; name: string } | null;
  allowedTransitions?: Status[];
}

const FORM_ID = 'contract-form';

function ExpiryBadge({ c }: { c: Contract }) {
  const t = useTranslations('bo.work');
  if (c.pastEnd) return <Badge tone="danger">{t('contracts.pastEnd')}</Badge>;
  if (c.expiringSoon) return <Badge tone="warning">{c.daysToExpiry === 0 ? t('contracts.expiresToday') : t('contracts.expiresIn', { days: c.daysToExpiry ?? 0 })}</Badge>;
  return null;
}

// ------------------------------------------------------------------------------------------------ form
function ContractForm({ open, onClose, contract }: { open: boolean; onClose: () => void; contract: Contract | null }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const customers = useCustomerOptions();
  const editing = !!contract;
  const locked = !!contract && ['SIGNED', 'ACTIVE', 'EXPIRED'].includes(contract.status);
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const date = z.string().trim().refine((v) => !v || isDateString(v), tc('errors.invalidDate'));
    return z
      .object({
        title: z.string().trim().min(1, req).max(200),
        contactId: z.string().min(1, req),
        projectId: z.string(),
        value: z.string().trim().refine((v) => !v || MONEY_RE.test(v), tc('errors.invalidAmount')),
        currencyCode: z.string().trim().refine((v) => !v || /^[A-Za-z]{3}$/.test(v), t('projects.form.errors.currency')),
        startDate: date,
        endDate: date,
        renewalDate: date,
        autoRenew: z.boolean(),
        body: z.string().max(100000),
      })
      .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { message: t('contracts.form.errors.dates'), path: ['endDate'] });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({
    title: contract?.title ?? '',
    contactId: contract?.contactId ?? '',
    projectId: contract?.projectId ?? '',
    value: contract?.value ? trimDecimal(contract.value) : '',
    currencyCode: contract?.currencyCode ?? '',
    startDate: contract?.startDate ?? '',
    endDate: contract?.endDate ?? '',
    renewalDate: contract?.renewalDate ?? '',
    autoRenew: contract?.autoRenew ?? false,
    body: contract?.body ?? '',
  });
  const { register, handleSubmit, reset, watch, setValue, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
      setServerErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, contract?.id]);

  const save = useApiMutation<Record<string, unknown>>({
    resource: 'contracts',
    silentError: true,
    mutationFn: (body) => (editing ? api(`/work/contracts/${contract!.id}`, { method: 'PATCH', body }) : api('/work/contracts', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: onClose,
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    setServerErrors({});
    const body: Record<string, unknown> = { title: v.title, projectId: nz(v.projectId), startDate: nz(v.startDate), endDate: nz(v.endDate), renewalDate: nz(v.renewalDate), autoRenew: v.autoRenew };
    // customer, value, currency and terms are frozen once signed: do not send them then
    if (!locked) Object.assign(body, { contactId: v.contactId, value: nz(v.value), currencyCode: nz(v.currencyCode)?.toUpperCase() ?? null, body: nz(v.body) });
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
      title={editing ? t('contracts.form.editTitle', { number: contract!.number }) : t('contracts.form.createTitle')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="submit" form={FORM_ID} size="sm" disabled={save.isPending}>{tc('actions.save')}</Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {serverError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger sm:col-span-2">{serverError}</p> : null}
        {locked ? <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm sm:col-span-2">{t('contracts.form.locked')}</p> : null}
        <Field id="cf-title" label={t('contracts.form.title')} required error={err('title')} className="sm:col-span-2">{(a) => <Input {...a} {...register('title')} autoComplete="off" />}</Field>
        <Field id="cf-customer" label={t('contracts.form.customer')} required error={err('contactId')}>
          {(a) => (
            <Select {...a} {...register('contactId')} disabled={locked}>
              <option value="">{t('contracts.form.pickCustomer')}</option>
              {(customers.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              {contract && !(customers.data?.items ?? []).some((c) => c.id === contract.contactId) ? <option value={contract.contactId}>{contract.contact.name}</option> : null}
            </Select>
          )}
        </Field>
        <Field id="cf-project" label={t('contracts.form.project')} error={err('projectId')}>{(a) => <ProjectSelect {...a} value={watch('projectId')} onChange={(v) => setValue('projectId', v, { shouldDirty: true })} />}</Field>
        <Field id="cf-value" label={t('contracts.form.value')} error={err('value')}>{(a) => <Input {...a} {...register('value')} inputMode="decimal" disabled={locked} />}</Field>
        <Field id="cf-currency" label={t('projects.form.currency')} hint={t('projects.form.currencyHint')} error={err('currencyCode')}>{(a) => <Input {...a} {...register('currencyCode')} maxLength={3} className="uppercase" disabled={locked} />}</Field>
        <Field id="cf-start" label={t('contracts.form.startDate')} error={err('startDate')}>{(a) => <Input {...a} {...register('startDate')} type="date" />}</Field>
        <Field id="cf-end" label={t('contracts.form.endDate')} error={err('endDate')}>{(a) => <Input {...a} {...register('endDate')} type="date" />}</Field>
        <Field id="cf-renewal" label={t('contracts.form.renewalDate')} error={err('renewalDate')}>{(a) => <Input {...a} {...register('renewalDate')} type="date" />}</Field>
        <label className="flex items-center gap-2 self-end pb-3 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" {...register('autoRenew')} />
          {t('contracts.form.autoRenew')}
        </label>
        <Field id="cf-body" label={t('contracts.form.terms')} error={err('body')} className="sm:col-span-2">{(a) => <Textarea {...a} {...register('body')} className="min-h-[160px]" disabled={locked} />}</Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ detail
function ContractDetail({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (c: Contract) => void }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const statusLabel = useStatusLabel('contract');
  const confirm = useConfirm();
  const canUpdate = useCan('contract:update');
  const canDelete = useCan('contract:delete');
  const q = useResource<Contract>('contracts', id ? `/work/contracts/${id}` : null);
  const c = q.data;
  const [signer, setSigner] = useState('');
  const [signing, setSigning] = useState(false);

  useEffect(() => {
    setSigning(false);
    setSigner('');
  }, [id]);

  const setStatus = useApiMutation<{ status: Status; signedByName?: string }>({
    resource: 'contracts',
    mutationFn: (body) => api(`/work/contracts/${id}/status`, { method: 'POST', body }),
    successMessage: tc('toast.updated'),
    onSuccess: () => setSigning(false),
  });
  const remove = useApiMutation<void>({ resource: 'contracts', mutationFn: () => api(`/work/contracts/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: onClose });

  const money = c?.value ? formatMoney(c.value, c.currencyCode ?? 'USD') : '-';
  return (
    <FormSheet
      open={id !== null}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={c ? `${c.number} - ${c.title}` : t('contracts.title')}
      width="lg"
      footer={
        <>
          {c && canDelete && c.status === 'DRAFT' ? (
            <Button type="button" variant="ghost" size="sm" className="mr-auto text-danger" onClick={async () => { if (await confirm({ danger: true, title: t('contracts.deleteTitle'), body: t('contracts.deleteBody') })) remove.mutate(); }}>{tc('actions.delete')}</Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.close')}</Button>
          {c && canUpdate && c.status !== 'TERMINATED' ? <Button type="button" size="sm" onClick={() => onEdit(c)}>{tc('actions.edit')}</Button> : null}
        </>
      }
    >
      {q.isLoading ? <div className="space-y-3"><Skeleton className="h-8 w-48" /><Skeleton className="h-32 w-full" /></div> : q.error || !c ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={c.status} label={statusLabel(c.status)} />
            <ExpiryBadge c={c} />
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.customer')}</dt><dd className="font-medium"><Link href={`/app/crm/contacts/${c.contact.id}`} className="hover:text-brand-primary hover:underline">{c.contact.name}</Link></dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.project')}</dt><dd className="font-medium">{c.project ? <Link href={`/app/work/projects/${c.project.id}`} className="hover:text-brand-primary hover:underline">{c.project.code} - {c.project.name}</Link> : '-'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.value')}</dt><dd className="tabular font-medium">{money}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.autoRenew')}</dt><dd className="font-medium">{c.autoRenew ? tc('actions.yes') : tc('actions.no')}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.startDate')}</dt><dd className="font-medium">{c.startDate ? formatDate(c.startDate, locale) : '-'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.endDate')}</dt><dd className="font-medium">{c.endDate ? formatDate(c.endDate, locale) : '-'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t('contracts.form.renewalDate')}</dt><dd className="font-medium">{c.renewalDate ? formatDate(c.renewalDate, locale) : '-'}</dd></div>
            {c.signedAt ? <div><dt className="text-xs text-muted-foreground">{t('contracts.signedBy')}</dt><dd className="font-medium">{c.signedByName} - {formatDateTime(c.signedAt, locale)}</dd></div> : null}
          </dl>

          {canUpdate && (c.allowedTransitions?.length ?? 0) > 0 ? (
            <section aria-labelledby="ct-flow" className="rounded-xl border border-border p-4">
              <h3 id="ct-flow" className="mb-2 text-sm font-bold">{t('contracts.workflow')}</h3>
              <div className="flex flex-wrap gap-2">
                {c.allowedTransitions!.map((s) => (
                  <Button
                    key={s}
                    size="sm"
                    variant={s === 'TERMINATED' ? 'outline' : 'primary'}
                    className={s === 'TERMINATED' ? 'text-danger' : ''}
                    disabled={setStatus.isPending}
                    onClick={async () => {
                      if (s === 'SIGNED') return setSigning(true);
                      if (s === 'TERMINATED' && !(await confirm({ danger: true, title: t('contracts.terminateTitle'), body: t('contracts.terminateBody'), confirmLabel: t('contracts.terminate') }))) return;
                      setStatus.mutate({ status: s });
                    }}
                  >
                    {t(`contracts.moveTo`, { status: statusLabel(s) })}
                  </Button>
                ))}
              </div>
              {signing ? (
                <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (signer.trim()) setStatus.mutate({ status: 'SIGNED', signedByName: signer.trim() }); }}>
                  <div className="min-w-[14rem] flex-1">
                    <label htmlFor="ct-signer" className="mb-1 block text-xs font-medium text-muted-foreground">{t('contracts.signerName')}</label>
                    <Input id="ct-signer" value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={160} autoFocus />
                  </div>
                  <Button type="submit" size="sm" disabled={!signer.trim() || setStatus.isPending}>{t('contracts.markSigned')}</Button>
                </form>
              ) : null}
            </section>
          ) : null}

          <section aria-labelledby="ct-terms">
            <h3 id="ct-terms" className="mb-2 text-sm font-bold">{t('contracts.form.terms')}</h3>
            {c.body ? <p className="whitespace-pre-wrap rounded-lg bg-surface-sunken p-3 text-sm">{c.body}</p> : <p className="text-sm text-muted-foreground">{t('contracts.noTerms')}</p>}
          </section>
        </div>
      )}
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ list
export function ContractsView() {
  const t = useTranslations('bo.work');
  const locale = useLocale();
  const statusLabel = useStatusLabel('contract');
  const canCreate = useCan('contract:create');
  const ls = useListState({ status: '', expiring: '' });
  const list = useList<Contract>('contracts', '/work/contracts', ls.params);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ contract: Contract | null } | null>(null);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open');
    if (id) setOpenId(id);
  }, []);

  const cols: Column<Contract>[] = [
    {
      key: 'number',
      header: t('contracts.cols.number'),
      cell: (c) => (
        <div className="min-w-0">
          <button type="button" onClick={() => setOpenId(c.id)} className="text-left font-semibold hover:text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{c.number}</button>
          <p className="truncate text-xs text-muted-foreground">{c.title}</p>
        </div>
      ),
    },
    { key: 'customer', header: t('contracts.cols.customer'), hideBelow: 'sm', cell: (c) => c.contact.name },
    { key: 'status', header: t('contracts.cols.status'), cell: (c) => <span className="inline-flex flex-wrap items-center gap-1.5"><StatusBadge status={c.status} label={statusLabel(c.status)} /><ExpiryBadge c={c} /></span> },
    { key: 'value', header: t('contracts.cols.value'), align: 'right', hideBelow: 'md', cell: (c) => <span className="tabular">{c.value ? formatMoney(c.value, c.currencyCode ?? 'USD') : '-'}</span> },
    { key: 'endDate', header: t('contracts.cols.endDate'), hideBelow: 'lg', cell: (c) => (c.endDate ? formatDate(c.endDate, locale) : '-') },
  ];

  return (
    <>
      <PageHeader
        title={t('contracts.title')}
        subtitle={t('contracts.subtitle')}
        actions={canCreate ? <Button size="sm" onClick={() => setForm({ contract: null })}><Plus className="h-4 w-4" aria-hidden="true" />{t('contracts.new')}</Button> : undefined}
      />
      <DataTable
        caption={t('contracts.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(c) => c.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('contracts.search')}
        emptyTitle={t('contracts.empty')}
        emptyBody={t('contracts.emptyBody')}
        emptyAction={canCreate ? <Button size="sm" onClick={() => setForm({ contract: null })}>{t('contracts.new')}</Button> : undefined}
        toolbar={
          <>
            <Select aria-label={t('contracts.cols.status')} className="h-9 w-auto" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('contracts.allStatuses')}</option>
              {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </Select>
            <Button size="sm" variant={ls.filters.expiring ? 'primary' : 'outline'} aria-pressed={!!ls.filters.expiring} onClick={() => ls.setFilters({ expiring: ls.filters.expiring ? '' : 'true' })}>
              {t('contracts.expiringFilter')}
            </Button>
          </>
        }
      />
      <ContractDetail id={form ? null : openId} onClose={() => setOpenId(null)} onEdit={(c) => setForm({ contract: c })} />
      <ContractForm open={form !== null} onClose={() => setForm(null)} contract={form?.contract ?? null} />
    </>
  );
}
