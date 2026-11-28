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
import { cleanCustomFields, CustomFieldInputs, fieldErrors, nz, splitTags, useCustomFields, useOwners, type Lead, type Stage } from './crm-shared';

const FORM_ID = 'lead-form';

/** ISO instant -> `datetime-local` value in the browser's time zone. */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function LeadFormSheet({
  open,
  onOpenChange,
  lead,
  stages,
  defaultStageId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  lead?: Lead | null;
  stages: Stage[];
  defaultStageId?: string;
  onSaved?: (l: Lead) => void;
}) {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!lead;
  const owners = useOwners('lead');
  const defs = useCustomFields('LEAD');
  const openStages = useMemo(() => stages.filter((s) => s.type === 'OPEN'), [stages]);
  const [cf, setCf] = useState<Record<string, unknown>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const opt = z.string().trim();
    return z.object({
      name: z.string().trim().min(1, tc('errors.required')).max(200),
      company: opt.max(200),
      email: opt.max(200).refine((v) => !v || z.string().email().safeParse(v).success, t('form.errors.email')),
      phone: opt.max(40),
      source: opt.max(120),
      stageId: opt,
      ownerId: opt,
      score: opt.refine((v) => !v || (/^\d{1,3}$/.test(v) && Number(v) <= 100), t('leads.form.errors.score')),
      expectedValue: opt.refine((v) => !v || /^\d+(\.\d{1,4})?$/.test(v), tc('errors.invalidAmount')),
      currencyCode: opt.refine((v) => !v || /^[A-Za-z]{3}$/.test(v), t('form.errors.currency')),
      expectedCloseDate: opt,
      nextFollowUpAt: opt,
      tags: opt.max(600),
    });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const initial = (l?: Lead | null): Values => ({
    name: l?.name ?? '',
    company: l?.company ?? '',
    email: l?.email ?? '',
    phone: l?.phone ?? '',
    source: l?.source ?? '',
    stageId: l?.stageId ?? defaultStageId ?? openStages[0]?.id ?? '',
    ownerId: l?.ownerId ?? '',
    score: l ? String(l.score) : '',
    expectedValue: l?.expectedValue ? String(Number(l.expectedValue)) : '',
    currencyCode: l?.currencyCode ?? '',
    expectedCloseDate: l?.expectedCloseDate ? l.expectedCloseDate.slice(0, 10) : '',
    nextFollowUpAt: toLocalInput(l?.nextFollowUpAt),
    tags: (l?.tags ?? []).join(', '),
  });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(lead), mode: 'onBlur' });
  useEffect(() => {
    if (open) {
      reset(initial(lead));
      setCf((lead?.customFields ?? {}) as Record<string, unknown>);
      setServerErrors({});
      setServerError(null);
    }
  }, [open, lead?.id, defaultStageId, openStages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>, Lead>({
    resource: ['leads', 'owners'],
    silentError: true,
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (body) => (editing ? api<Lead>(`/crm/leads/${lead!.id}`, { method: 'PATCH', body }) : api<Lead>('/crm/leads', { method: 'POST', body })),
    onSuccess: (saved) => {
      onOpenChange(false);
      onSaved?.(saved);
    },
  });

  const submit = handleSubmit((v) => {
    setServerErrors({});
    setServerError(null);
    const body: Record<string, unknown> = {
      name: v.name,
      company: nz(v.company),
      email: nz(v.email)?.toLowerCase() ?? null,
      phone: nz(v.phone),
      source: nz(v.source),
      ownerId: nz(v.ownerId),
      expectedValue: nz(v.expectedValue),
      currencyCode: nz(v.currencyCode)?.toUpperCase() ?? null,
      expectedCloseDate: nz(v.expectedCloseDate),
      nextFollowUpAt: v.nextFollowUpAt ? new Date(v.nextFollowUpAt).toISOString() : null,
      tags: splitTags(v.tags),
      customFields: cleanCustomFields(cf),
    };
    if (v.score) body.score = Number(v.score);
    if (!editing && v.stageId) body.stageId = v.stageId;
    mutation.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const rest: Record<string, string> = {};
        for (const [path, message] of Object.entries(fe)) {
          if (path.startsWith('customFields.')) rest[path] = message;
          else if (path in v) setError(path as keyof Values, { message });
          else rest[path] = message;
        }
        setServerErrors(rest);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
        else if (Object.keys(rest).some((k) => !k.startsWith('customFields.'))) setServerError(Object.values(rest).join(' '));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={editing ? t('leads.form.titleEdit') : t('leads.form.titleCreate')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="lf-name" label={t('leads.fields.name')} required error={err('name')} className="sm:col-span-2">
            {(a) => <Input {...a} autoComplete="off" {...register('name')} />}
          </Field>
          <Field id="lf-company" label={t('leads.fields.company')} error={err('company')}>
            {(a) => <Input {...a} {...register('company')} />}
          </Field>
          <Field id="lf-source" label={t('fields.source')} error={err('source')}>
            {(a) => <Input {...a} {...register('source')} />}
          </Field>
          <Field id="lf-email" label={tc('fields.email')} error={err('email') ?? serverErrors.email}>
            {(a) => <Input {...a} type="email" autoComplete="off" {...register('email')} />}
          </Field>
          <Field id="lf-phone" label={tc('fields.phone')} error={err('phone')}>
            {(a) => <Input {...a} type="tel" {...register('phone')} />}
          </Field>
          {!editing ? (
            <Field id="lf-stage" label={t('leads.fields.stage')} error={err('stageId')}>
              {(a) => (
                <Select {...a} {...register('stageId')}>
                  {openStages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          <Field id="lf-owner" label={t('fields.owner')} error={err('ownerId')}>
            {(a) => (
              <Select {...a} {...register('ownerId')}>
                <option value="">{t('fields.noOwner')}</option>
                {owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="lf-score" label={t('leads.fields.score')} hint={t('leads.form.scoreHint')} error={err('score')}>
            {(a) => <Input {...a} inputMode="numeric" {...register('score')} />}
          </Field>
          <Field id="lf-value" label={t('leads.fields.expectedValue')} error={err('expectedValue') ?? serverErrors.expectedValue}>
            {(a) => <Input {...a} inputMode="decimal" {...register('expectedValue')} />}
          </Field>
          <Field id="lf-currency" label={t('fields.currency')} hint={t('form.currencyHint')} error={err('currencyCode') ?? serverErrors.currencyCode}>
            {(a) => <Input {...a} maxLength={3} className="uppercase" {...register('currencyCode')} />}
          </Field>
          <Field id="lf-close" label={t('leads.fields.expectedCloseDate')} error={err('expectedCloseDate') ?? serverErrors.expectedCloseDate}>
            {(a) => <Input {...a} type="date" {...register('expectedCloseDate')} />}
          </Field>
          <Field id="lf-followup" label={t('leads.fields.nextFollowUp')} error={err('nextFollowUpAt')}>
            {(a) => <Input {...a} type="datetime-local" {...register('nextFollowUpAt')} />}
          </Field>
          <Field id="lf-tags" label={t('fields.tags')} hint={t('form.tagsHint')} error={err('tags')}>
            {(a) => <Input {...a} {...register('tags')} />}
          </Field>
        </div>
        <CustomFieldInputs defs={defs} values={cf} onChange={(k, v) => setCf((cur) => ({ ...cur, [k]: v }))} errors={serverErrors} idPrefix="lead-cf" />
      </form>
    </FormSheet>
  );
}
