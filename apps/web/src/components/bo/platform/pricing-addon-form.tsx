'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet } from '@/components/bo';
import { applyApiFieldErrors, DECIMAL_RE, emptyToNull, INT_RE, SLUG_RE, SwitchField, trimDecimal, useCodedMutation } from './platform2-ui';
import { PLAN_MODELS, type PlanModel } from './pricing-plan-form';

export const ADDON_KINDS = ['ONE_TIME', 'RECURRING_MONTHLY', 'RECURRING_ANNUAL'] as const;
export type AddonKind = (typeof ADDON_KINDS)[number];
export interface Addon {
  id: string;
  key: string;
  name: string;
  description: string | null;
  kind: AddonKind;
  appliesTo: PlanModel | null;
  currencyCode: string;
  amount: string;
  unit: string | null;
  isActive: boolean;
  sortOrder: number;
}

interface Values {
  key: string;
  name: string;
  description: string;
  kind: AddonKind;
  appliesTo: '' | PlanModel;
  currencyCode: string;
  amount: string;
  unit: string;
  isActive: boolean;
  sortOrder: string;
}
const blank: Values = { key: '', name: '', description: '', kind: 'ONE_TIME', appliesTo: '', currencyCode: 'USD', amount: '', unit: '', isActive: true, sortOrder: '0' };
const FIELDS = ['key', 'name', 'description', 'kind', 'appliesTo', 'currencyCode', 'amount', 'unit', 'isActive', 'sortOrder'] as const;

export function AddonFormSheet({ open, onOpenChange, addon }: { open: boolean; onOpenChange: (o: boolean) => void; addon?: Addon | null }) {
  const t = useTranslations('bo.platform.pricing');
  const tc = useTranslations('bo.common');
  const editing = !!addon;
  const schema = useMemo(
    () =>
      z.object({
        key: z.string().trim().refine((v) => editing || SLUG_RE.test(v), t('addonForm.errors.slug')),
        name: z.string().trim().min(2, t('addonForm.errors.name')).max(120, t('addonForm.errors.name')),
        description: z.string().trim().max(1000, t('addonForm.errors.description')),
        kind: z.enum(ADDON_KINDS),
        appliesTo: z.enum(['', ...PLAN_MODELS]),
        currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/, t('priceForm.errors.currency')),
        amount: z.string().trim().refine((v) => DECIMAL_RE.test(v), t('priceForm.errors.amount')),
        unit: z.string().trim().max(40, t('addonForm.errors.unit')),
        isActive: z.boolean(),
        sortOrder: z.string().trim().refine((v) => INT_RE.test(v) && Number(v) <= 10_000, t('planForm.errors.integer')),
      }),
    [t, editing],
  );
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank });
  useEffect(() => {
    if (!open) return;
    form.reset(
      addon
        ? { key: addon.key, name: addon.name, description: addon.description ?? '', kind: addon.kind, appliesTo: addon.appliesTo ?? '', currencyCode: addon.currencyCode, amount: trimDecimal(addon.amount), unit: addon.unit ?? '', isActive: addon.isActive, sortOrder: String(addon.sortOrder) }
        : blank,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, addon]);

  const save = useCodedMutation<Values>({
    resource: 'platform-pricing',
    quiet: true,
    codes: { ADDON_KEY_TAKEN: t('errors.ADDON_KEY_TAKEN') },
    successMessage: editing ? t('toast.addonUpdated') : t('toast.addonCreated'),
    mutationFn: (v) => {
      const body = {
        name: v.name.trim(), description: emptyToNull(v.description), kind: v.kind, appliesTo: v.appliesTo === '' ? null : v.appliesTo, currencyCode: v.currencyCode.trim().toUpperCase(), amount: v.amount.trim(),
        unit: emptyToNull(v.unit), isActive: v.isActive, sortOrder: Number(v.sortOrder),
      };
      return editing ? api(`/licensing/pricing/addons/${addon!.id}`, { method: 'PATCH', body }) : api('/licensing/pricing/addons', { method: 'POST', body: { ...body, key: v.key.trim() } });
    },
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit((v) => save.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, FIELDS) }));
  const err = form.formState.errors;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('addonForm.editTitle', { name: addon!.name }) : t('addonForm.createTitle')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="addon-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="addon-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field id="ad-key" label={t('planForm.key')} hint={editing ? t('planForm.keyLocked') : t('planForm.keyHint')} required error={err.key?.message}>
          {(a) => <Input {...a} {...form.register('key')} readOnly={editing} autoComplete="off" placeholder="extra-installation" className="font-mono text-xs" />}
        </Field>
        <Field id="ad-name" label={t('planForm.name')} required error={err.name?.message}>
          {(a) => <Input {...a} {...form.register('name')} />}
        </Field>
        <Field id="ad-desc" label={t('planForm.description')} optionalText={t('planForm.optional')} error={err.description?.message} className="sm:col-span-2">
          {(a) => <Textarea {...a} {...form.register('description')} rows={3} />}
        </Field>
        <Field id="ad-kind" label={t('addonForm.kind')} error={err.kind?.message}>
          {(a) => (
            <Select {...a} {...form.register('kind')}>
              {ADDON_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`addonKind.${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ad-applies" label={t('addonForm.appliesTo')} error={err.appliesTo?.message}>
          {(a) => (
            <Select {...a} {...form.register('appliesTo')}>
              <option value="">{t('addonForm.bothModels')}</option>
              {PLAN_MODELS.map((m) => (
                <option key={m} value={m}>
                  {t(`model.${m}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ad-currency" label={t('priceForm.currency')} error={err.currencyCode?.message}>
          {(a) => <Input {...a} {...form.register('currencyCode')} maxLength={3} autoComplete="off" className="uppercase" />}
        </Field>
        <Field id="ad-amount" label={t('priceForm.amount')} hint={t('priceForm.amountHint')} required error={err.amount?.message}>
          {(a) => <Input {...a} {...form.register('amount')} inputMode="decimal" autoComplete="off" />}
        </Field>
        <Field id="ad-unit" label={t('addonForm.unit')} hint={t('addonForm.unitHint')} optionalText={t('planForm.optional')} error={err.unit?.message}>
          {(a) => <Input {...a} {...form.register('unit')} />}
        </Field>
        <Field id="ad-sort" label={t('planForm.sortOrder')} required error={err.sortOrder?.message}>
          {(a) => <Input {...a} {...form.register('sortOrder')} inputMode="numeric" />}
        </Field>
        <div className="sm:col-span-2">
          <SwitchField label={t('planForm.isActive')} hint={t('addonForm.isActiveHint')} checked={form.watch('isActive')} onCheckedChange={(v) => form.setValue('isActive', v, { shouldDirty: true })} />
        </div>
      </form>
    </FormSheet>
  );
}
