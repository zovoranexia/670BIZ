'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { fieldErrors, nz } from './purchases-shared';

export interface SupplierFields {
  id: string;
  code: string | null;
  name: string;
  type: 'PERSON' | 'COMPANY';
  email: string | null;
  phone: string | null;
  mobile: string | null;
  website: string | null;
  taxId: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  paymentTermsDays: number | null;
}

/** Suppliers are Contacts with isSupplier = true; they are created and edited through POST/PATCH /crm/suppliers. */
export function SupplierFormSheet({ open, onOpenChange, supplier, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; supplier?: SupplierFields | null; onSaved?: (id: string) => void }) {
  const t = useTranslations('bo.purchases.suppliers.form');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const editing = !!supplier;
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(200),
        type: z.enum(['PERSON', 'COMPANY']),
        code: z.string().trim().max(40),
        email: z.string().trim().max(200).refine((v) => v === '' || /^\S+@\S+\.\S+$/.test(v), t('emailInvalid')),
        phone: z.string().trim().max(40),
        mobile: z.string().trim().max(40),
        website: z.string().trim().max(200),
        taxId: z.string().trim().max(60),
        paymentTermsDays: z.string().trim().refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) <= 365), t('termsInvalid')),
        status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']),
      }),
    [tc, t],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (s?: SupplierFields | null): Values => ({
    name: s?.name ?? '',
    type: s?.type ?? 'COMPANY',
    code: s?.code ?? '',
    email: s?.email ?? '',
    phone: s?.phone ?? '',
    mobile: s?.mobile ?? '',
    website: s?.website ?? '',
    taxId: s?.taxId ?? '',
    paymentTermsDays: s?.paymentTermsDays === null || s?.paymentTermsDays === undefined ? '' : String(s.paymentTermsDays),
    status: s?.status ?? 'ACTIVE',
  });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(supplier) });
  useEffect(() => {
    if (open) {
      reset(toValues(supplier));
      setServerError(null);
    }
  }, [open, supplier?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  const save = useApiMutation<Record<string, unknown>, { id: string }>({
    resource: ['suppliers', 'bills', 'purchase-orders', 'purchasing-lookups'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (b) => (editing ? api<{ id: string }>(`/crm/suppliers/${supplier!.id}`, { method: 'PATCH', body: b }) : api<{ id: string }>('/crm/suppliers', { method: 'POST', body: b })),
    onSuccess: (s) => {
      onOpenChange(false);
      onSaved?.(s.id);
    },
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    const body: Record<string, unknown> = {
      name: v.name, type: v.type, code: nz(v.code), email: nz(v.email), phone: nz(v.phone), mobile: nz(v.mobile), website: nz(v.website), taxId: nz(v.taxId), status: v.status,
      paymentTermsDays: v.paymentTermsDays === '' ? null : Number(v.paymentTermsDays),
    };
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const first = Object.entries(fe).find(([p]) => p in v);
        if (first) setError(first[0] as keyof Values, { message: first[1] });
        else setServerError(message(e));
      },
    });
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('editTitle') : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="supplier-form" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="supplier-form" onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-2">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger sm:col-span-2">
            {serverError}
          </p>
        ) : null}
        <Field id="sp-name" label={tc('fields.name')} required error={err('name')} className="sm:col-span-2">
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <Field id="sp-type" label={t('type')}>
          {(a) => (
            <Select {...a} {...register('type')}>
              <option value="COMPANY">{t('company')}</option>
              <option value="PERSON">{t('person')}</option>
            </Select>
          )}
        </Field>
        <Field id="sp-code" label={t('code')} error={err('code')}>
          {(a) => <Input {...a} {...register('code')} />}
        </Field>
        <Field id="sp-email" label={tc('fields.email')} error={err('email')}>
          {(a) => <Input {...a} {...register('email')} type="email" autoComplete="off" />}
        </Field>
        <Field id="sp-phone" label={tc('fields.phone')} error={err('phone')}>
          {(a) => <Input {...a} {...register('phone')} type="tel" />}
        </Field>
        <Field id="sp-mobile" label={t('mobile')} error={err('mobile')}>
          {(a) => <Input {...a} {...register('mobile')} type="tel" />}
        </Field>
        <Field id="sp-web" label={t('website')} error={err('website')}>
          {(a) => <Input {...a} {...register('website')} />}
        </Field>
        <Field id="sp-tax" label={t('taxId')} error={err('taxId')}>
          {(a) => <Input {...a} {...register('taxId')} />}
        </Field>
        <Field id="sp-terms" label={t('terms')} hint={t('termsHint')} error={err('paymentTermsDays')}>
          {(a) => <Input {...a} {...register('paymentTermsDays')} inputMode="numeric" className="tabular" />}
        </Field>
        <Field id="sp-status" label={tc('fields.status')} className="sm:col-span-2">
          {(a) => (
            <Select {...a} {...register('status')}>
              <option value="ACTIVE">{t('statusActive')}</option>
              <option value="INACTIVE">{t('statusInactive')}</option>
              <option value="BLOCKED">{t('statusBlocked')}</option>
            </Select>
          )}
        </Field>
      </form>
    </FormSheet>
  );
}
