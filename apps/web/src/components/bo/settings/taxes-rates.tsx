'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { DataTable, FormSheet, StatusBadge, useApiMutation, useCan, useConfirm, useResource, type Column } from '@/components/bo';
import { asPaged, FormError, SwitchRow, useFormErrors, useNotifyError } from './settings2-ui';

export interface TaxRate {
  id: string;
  name: string;
  code: string | null;
  ratePercent: string;
  isCompound: boolean;
  isDefault: boolean;
  isActive: boolean;
  accountId: string | null;
}
interface Account {
  id: string;
  code: string;
  name: string;
  type: string;
  isPostable?: boolean;
  isActive?: boolean;
}

const schema = (m: (k: 'nameRequired' | 'rateInvalid' | 'rateMax') => string, defaultInactive: string) =>
  z
    .object({
      name: z.string().trim().min(1, m('nameRequired')).max(80, m('nameRequired')),
      code: z.string().trim().max(30),
      ratePercent: z
        .string()
        .trim()
        .regex(/^\d+(\.\d{1,4})?$/, m('rateInvalid'))
        .refine((v) => Number(v) <= 100, m('rateMax')),
      isCompound: z.boolean(),
      isDefault: z.boolean(),
      isActive: z.boolean(),
      accountId: z.string(),
    })
    .refine((v) => !v.isDefault || v.isActive, { path: ['isActive'], message: defaultInactive });
type FormValues = z.infer<ReturnType<typeof schema>>;

/** Display only: trims trailing zeros of the 4-decimal API string. */
export function useRateFormatter() {
  const locale = useLocale();
  return (v: string) => `${new Intl.NumberFormat(locale === 'tet' ? 'pt-PT' : locale, { maximumFractionDigits: 4 }).format(Number(v))}%`;
}

function TaxRateSheet({ open, onOpenChange, rate }: { open: boolean; onOpenChange: (o: boolean) => void; rate: TaxRate | null }) {
  const t = useTranslations('bo.settings.taxes');
  const tc = useTranslations('bo.common');
  const baseId = useId();
  const canAccounts = useCan('account:read');
  const accounts = useResource<Account[]>('accounts', canAccounts && open ? '/accounting/accounts' : null);
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema((k) => t(`errors.${k}`), t('codes.DEFAULT_TAX_INACTIVE'))),
    defaultValues: { name: '', code: '', ratePercent: '', isCompound: false, isDefault: false, isActive: true, accountId: '' },
  });
  const applyError = useFormErrors(form, {
    TAX_RATE_EXISTS: t('codes.TAX_RATE_EXISTS'),
    DEFAULT_TAX_INACTIVE: t('codes.DEFAULT_TAX_INACTIVE'),
    ACCOUNT_NOT_FOUND: t('codes.ACCOUNT_NOT_FOUND'),
  });

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    form.reset(
      rate
        ? { name: rate.name, code: rate.code ?? '', ratePercent: String(Number(rate.ratePercent)), isCompound: rate.isCompound, isDefault: rate.isDefault, isActive: rate.isActive, accountId: rate.accountId ?? '' }
        : { name: '', code: '', ratePercent: '', isCompound: false, isDefault: false, isActive: true, accountId: '' },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, rate?.id]);

  const save = useApiMutation<FormValues>({
    resource: 'taxrates',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (v) => {
      const body = { name: v.name.trim(), code: v.code.trim() || null, ratePercent: v.ratePercent.trim(), isCompound: v.isCompound, isDefault: v.isDefault, isActive: v.isActive, accountId: v.accountId || null };
      return rate ? api(`/tax-rates/${rate.id}`, { method: 'PATCH', body }) : api('/tax-rates', { method: 'POST', body });
    },
    onSuccess: () => onOpenChange(false),
  });

  const errors = form.formState.errors;
  const accountOptions = (accounts.data ?? []).filter((a) => (a.type === 'LIABILITY' || a.type === 'ASSET') && a.isPostable !== false && (a.isActive !== false || a.id === rate?.accountId));

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => !save.isPending && onOpenChange(o)}
      title={rate ? t('rates.form.editTitle') : t('rates.form.createTitle')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="taxrate-form" disabled={save.isPending}>
            {t('rates.form.submit')}
          </Button>
        </>
      }
    >
      <form
        id="taxrate-form"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit((v) => {
          setFormError(null);
          save.mutate(v, { onError: (e) => setFormError(applyError(e)) });
        })}
      >
        <FormError message={formError} />
        <Field id={`${baseId}-name`} label={t('rates.form.name')} required error={errors.name?.message}>
          {(aria) => <Input {...aria} maxLength={80} autoComplete="off" placeholder={t('rates.form.namePlaceholder')} {...form.register('name')} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${baseId}-rate`} label={t('rates.form.rate')} hint={t('rates.form.rateHint')} required error={errors.ratePercent?.message}>
            {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" className="tabular" {...form.register('ratePercent')} />}
          </Field>
          <Field id={`${baseId}-code`} label={t('rates.form.code')} error={errors.code?.message}>
            {(aria) => <Input {...aria} maxLength={30} autoComplete="off" {...form.register('code')} />}
          </Field>
        </div>
        {canAccounts ? (
          <Field id={`${baseId}-acct`} label={t('rates.form.account')} hint={t('rates.form.accountHint')} error={errors.accountId?.message}>
            {(aria) => (
              <Select {...aria} {...form.register('accountId')}>
                <option value="">{t('rates.form.accountNone')}</option>
                {accountOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} - {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <div className="space-y-2">
          <Controller control={form.control} name="isCompound" render={({ field }) => <SwitchRow id={`${baseId}-compound`} label={t('rates.form.compound')} hint={t('rates.form.compoundHint')} checked={field.value} onCheckedChange={field.onChange} />} />
          <Controller control={form.control} name="isDefault" render={({ field }) => <SwitchRow id={`${baseId}-default`} label={t('rates.form.isDefault')} hint={t('rates.form.isDefaultHint')} checked={field.value} onCheckedChange={field.onChange} />} />
          <Controller control={form.control} name="isActive" render={({ field }) => <SwitchRow id={`${baseId}-active`} label={t('rates.form.active')} checked={field.value} onCheckedChange={field.onChange} />} />
          {errors.isActive?.message ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {errors.isActive.message}
            </p>
          ) : null}
        </div>
      </form>
    </FormSheet>
  );
}

export function TaxRatesTab() {
  const t = useTranslations('bo.settings.taxes');
  const confirm = useConfirm();
  const canManage = useCan('tax_rate:manage');
  const fmt = useRateFormatter();
  const q = useResource<TaxRate[]>('taxrates', '/tax-rates');
  const [sheet, setSheet] = useState<{ rate: TaxRate | null } | null>(null);
  const [last, setLast] = useState<TaxRate | null>(null);
  const notify = useNotifyError({ TAX_RATE_IN_USE: t('codes.TAX_RATE_IN_USE'), TAX_RATE_IS_DEFAULT: t('codes.TAX_RATE_IS_DEFAULT') });
  const tc = useTranslations('bo.common');
  const remove = useApiMutation<string>({ resource: 'taxrates', silentError: true, mutationFn: (id) => api(`/tax-rates/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const open = (rate: TaxRate | null) => {
    setLast(rate);
    setSheet({ rate });
  };
  const askDelete = async (r: TaxRate) => {
    if (await confirm({ danger: true, title: t('rates.delete.title'), body: t('rates.delete.body', { name: r.name }) })) remove.mutate(r.id, { onError: notify });
  };

  const columns: Column<TaxRate>[] = [
    { key: 'name', header: t('rates.columns.name'), cell: (r) => <span className="font-semibold">{r.name}</span> },
    { key: 'code', header: t('rates.columns.code'), cell: (r) => r.code ?? <span className="text-muted-foreground">-</span>, hideBelow: 'sm' },
    { key: 'rate', header: t('rates.columns.rate'), cell: (r) => <span className="tabular">{fmt(r.ratePercent)}</span>, align: 'right' },
    {
      key: 'flags',
      header: t('rates.columns.flags'),
      hideBelow: 'md',
      cell: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.isDefault ? <Badge tone="brand">{t('rates.default')}</Badge> : null}
          {r.isCompound ? <Badge tone="neutral">{t('rates.compound')}</Badge> : null}
        </div>
      ),
    },
    { key: 'status', header: t('rates.columns.status'), cell: (r) => <StatusBadge status={r.isActive ? 'ACTIVE' : 'INACTIVE'} label={r.isActive ? t('rates.active') : t('rates.inactive')} /> },
    {
      key: 'actions',
      header: t('rates.columns.actions'),
      align: 'right',
      cell: (r) =>
        canManage ? (
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => open(r)} aria-label={`${tc('actions.edit')}: ${r.name}`}>
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void askDelete(r)} aria-label={`${tc('actions.delete')}: ${r.name}`} className="text-danger hover:text-danger">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ) : null,
    },
  ];

  const add = canManage ? (
    <Button onClick={() => open(null)}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('rates.new')}
    </Button>
  ) : null;

  return (
    <div>
      <div className="mb-3 flex justify-end">{add}</div>
      <DataTable
        caption={t('rates.caption')}
        columns={columns}
        data={asPaged(q.data)}
        loading={q.isLoading}
        fetching={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(r) => r.id}
        onPage={() => undefined}
        emptyTitle={t('rates.emptyTitle')}
        emptyBody={t('rates.emptyBody')}
        emptyAction={add}
      />
      <TaxRateSheet open={sheet !== null} onOpenChange={(o) => !o && setSheet(null)} rate={last} />
    </div>
  );
}
