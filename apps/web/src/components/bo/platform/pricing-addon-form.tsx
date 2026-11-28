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
import { ADDON_UNIT_LABELS, SUPPORTED_ADDON_KINDS } from '@670biz/shared';
import { applyApiFieldErrors, emptyToNull, INT_RE, SLUG_RE, SwitchField, trimDecimal, useCodedMutation } from './platform2-ui';
import { PLAN_MODELS, type PlanModel } from './pricing-plan-form';

/** Billing kinds the estimator can charge. (The database also knows RECURRING_MONTHLY, but nothing bills it, so it is not offered.) */
export const ADDON_KINDS = SUPPORTED_ADDON_KINDS;
export type AddonKind = (typeof ADDON_KINDS)[number] | 'RECURRING_MONTHLY';
const PRICE_RE = /^\d{1,7}(\.\d{1,2})?$/;
type Unit = (typeof ADDON_UNIT_LABELS)[number];
const UNIT_KEY: Record<Unit, string> = { flat: 'flat', 'per installation': 'perInstallation', 'per gateway': 'perGateway', 'per day': 'perDay', 'per year': 'perYear' };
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
  kind: (typeof ADDON_KINDS)[number];
  appliesTo: '' | PlanModel;
  currencyCode: 'USD';
  amount: string;
  unit: Unit;
  isActive: boolean;
  sortOrder: string;
}
const blank: Values = { key: '', name: '', description: '', kind: 'ONE_TIME', appliesTo: '', currencyCode: 'USD', amount: '', unit: 'flat', isActive: true, sortOrder: '0' };
const asUnit = (u: string | null): Unit => ((ADDON_UNIT_LABELS as readonly string[]).includes(u ?? '') ? (u as Unit) : 'flat');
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
        kind: z.enum(ADDON_KINDS, { message: t('addonForm.errors.kind') }),
        appliesTo: z.enum(['', ...PLAN_MODELS]),
        currencyCode: z.literal('USD'),
        amount: z.string().trim().refine((v) => PRICE_RE.test(v) && Number(v) > 0, t('priceForm.errors.amount')),
        unit: z.enum(ADDON_UNIT_LABELS),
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
        ? { key: addon.key, name: addon.name, description: addon.description ?? '', kind: addon.kind === 'RECURRING_MONTHLY' ? 'ONE_TIME' : addon.kind, appliesTo: addon.appliesTo ?? '', currencyCode: 'USD', amount: trimDecimal(addon.amount), unit: asUnit(addon.unit), isActive: addon.isActive, sortOrder: String(addon.sortOrder) }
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
        name: v.name.trim(), description: emptyToNull(v.description), kind: v.kind, appliesTo: v.appliesTo === '' ? null : v.appliesTo, currencyCode: 'USD', amount: v.amount.trim(),
        unit: v.unit, isActive: v.isActive, sortOrder: Number(v.sortOrder),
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
          {(a) => <Input {...a} {...form.register('currencyCode')} readOnly autoComplete="off" className="uppercase" />}
        </Field>
        <Field id="ad-amount" label={t('priceForm.amount')} hint={t('priceForm.amountHint')} required error={err.amount?.message}>
          {(a) => <Input {...a} {...form.register('amount')} inputMode="decimal" autoComplete="off" />}
        </Field>
        <Field id="ad-unit" label={t('addonForm.unit')} hint={t('addonForm.unitHint')} error={err.unit?.message}>
          {(a) => (
            <Select {...a} {...form.register('unit')}>
              {ADDON_UNIT_LABELS.map((u) => (
                <option key={u} value={u}>
                  {t(`addonUnit.${UNIT_KEY[u]}` as 'addonUnit.flat')}
                </option>
              ))}
            </Select>
          )}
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
