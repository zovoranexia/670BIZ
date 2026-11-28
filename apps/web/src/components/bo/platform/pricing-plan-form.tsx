'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet } from '@/components/bo';
import { applyApiFieldErrors, emptyToNull, INT_RE, intOrNull, SLUG_RE, SwitchField, useCodedMutation } from './platform2-ui';

export const PLAN_MODELS = ['PERPETUAL_LICENSE', 'MANAGED_HYBRID'] as const;
export const PRICE_KINDS = ['LICENSE_ONE_TIME', 'SETUP_FEE', 'HOSTING_MONTHLY', 'HOSTING_ANNUAL', 'SUPPORT_RENEWAL_ANNUAL'] as const;
export type PlanModel = (typeof PLAN_MODELS)[number];
export type PriceKind = (typeof PRICE_KINDS)[number];

export interface Price {
  id: string;
  planId: string;
  kind: PriceKind;
  currencyCode: string;
  amount: string;
  isActive: boolean;
}
type Translations = Record<string, Record<string, unknown>>;
export interface Plan {
  id: string;
  key: string;
  model: PlanModel;
  name: string;
  tagline: string | null;
  description: string | null;
  features: string[] | null;
  translations: Translations | null;
  includesSourceCode: boolean;
  whiteLabel: boolean;
  maxInstallations: number | null;
  maxUsers: number | null;
  includedUsers: number | null;
  includedUpdateMonths: number;
  supportLevel: string | null;
  isFeatured: boolean;
  isActive: boolean;
  sortOrder: number;
  prices: Price[];
  /** What the plan still needs before the website can sell it (empty = sellable). */
  missing?: string[];
}

const LOCALES = ['pt', 'tet', 'id'] as const;
type Loc = (typeof LOCALES)[number];
interface Tr {
  name: string;
  tagline: string;
  description: string;
}
interface Values {
  key: string;
  model: PlanModel;
  name: string;
  tagline: string;
  description: string;
  features: { value: string }[];
  includesSourceCode: boolean;
  whiteLabel: boolean;
  maxInstallations: string;
  maxUsers: string;
  includedUsers: string;
  includedUpdateMonths: string;
  supportLevel: string;
  isFeatured: boolean;
  isActive: boolean;
  sortOrder: string;
  tr: Record<Loc, Tr>;
}
const FIELDS = ['key', 'model', 'name', 'tagline', 'description', 'features', 'includesSourceCode', 'whiteLabel', 'maxInstallations', 'maxUsers', 'includedUsers', 'includedUpdateMonths', 'supportLevel', 'isFeatured', 'isActive', 'sortOrder', 'translations'] as const;

const blankTr: Tr = { name: '', tagline: '', description: '' };
const blank: Values = {
  key: '', model: 'PERPETUAL_LICENSE', name: '', tagline: '', description: '', features: [], includesSourceCode: false, whiteLabel: true, maxInstallations: '', maxUsers: '', includedUsers: '', includedUpdateMonths: '12',
  supportLevel: '', isFeatured: false, isActive: true, sortOrder: '0', tr: { pt: blankTr, tet: blankTr, id: blankTr },
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function toValues(p: Plan): Values {
  const tr = (l: Loc): Tr => ({ name: str(p.translations?.[l]?.name), tagline: str(p.translations?.[l]?.tagline), description: str(p.translations?.[l]?.description) });
  return {
    key: p.key, model: p.model, name: p.name, tagline: p.tagline ?? '', description: p.description ?? '', features: (p.features ?? []).map((value) => ({ value })), includesSourceCode: p.includesSourceCode, whiteLabel: p.whiteLabel,
    maxInstallations: p.maxInstallations === null ? '' : String(p.maxInstallations), maxUsers: p.maxUsers === null ? '' : String(p.maxUsers), includedUsers: p.includedUsers === null ? '' : String(p.includedUsers), includedUpdateMonths: String(p.includedUpdateMonths),
    supportLevel: p.supportLevel ?? '', isFeatured: p.isFeatured, isActive: p.isActive, sortOrder: String(p.sortOrder), tr: { pt: tr('pt'), tet: tr('tet'), id: tr('id') },
  };
}

/** Per-locale override: only name / tagline / description are edited; any other keys already stored (e.g. translated features) are preserved. */
function mergeTranslations(existing: Translations | null, tr: Values['tr']): Translations {
  const out: Translations = { ...(existing ?? {}) };
  for (const l of LOCALES) {
    const next: Record<string, unknown> = { ...(out[l] ?? {}) };
    for (const k of ['name', 'tagline', 'description'] as const) {
      const v = tr[l][k].trim();
      if (v) next[k] = v;
      else delete next[k];
    }
    if (Object.keys(next).length) out[l] = next;
    else delete out[l];
  }
  return out;
}

export function PlanFormSheet({ open, onOpenChange, plan }: { open: boolean; onOpenChange: (o: boolean) => void; plan?: Plan | null }) {
  const t = useTranslations('bo.platform.pricing');
  const tc = useTranslations('bo.common');
  const editing = !!plan;

  const intField = (min: number, max: number | null, blankOk: boolean) =>
    z.string().trim().refine((v) => (v === '' ? blankOk : INT_RE.test(v) && Number(v) >= min && (max === null || Number(v) <= max)), t('planForm.errors.integer'));
  const trSchema = z.object({ name: z.string().trim().max(120, t('planForm.errors.name')), tagline: z.string().trim().max(200, t('planForm.errors.tagline')), description: z.string().trim().max(2000, t('planForm.errors.description')) });
  const schema = useMemo(
    () =>
      z.object({
        key: z.string().trim().refine((v) => editing || SLUG_RE.test(v), t('planForm.errors.slug')),
        model: z.enum(PLAN_MODELS),
        name: z.string().trim().min(2, t('planForm.errors.name')).max(120, t('planForm.errors.name')),
        tagline: z.string().trim().max(200, t('planForm.errors.tagline')),
        description: z.string().trim().max(2000, t('planForm.errors.description')),
        features: z.array(z.object({ value: z.string().trim().max(200, t('planForm.errors.feature')) })).max(50),
        includesSourceCode: z.boolean(),
        whiteLabel: z.boolean(),
        maxInstallations: intField(1, 1000, true),
        maxUsers: intField(1, null, true),
        includedUsers: intField(1, 100_000, true),
        includedUpdateMonths: intField(0, 120, false),
        supportLevel: z.string().trim().max(30, t('planForm.errors.supportLevel')),
        isFeatured: z.boolean(),
        isActive: z.boolean(),
        sortOrder: intField(0, 10_000, false),
        tr: z.object({ pt: trSchema, tet: trSchema, id: trSchema }),
      })
      // A managed plan cannot be sold without knowing how many users its hosting fee covers.
      .superRefine((v, ctx) => {
        if (v.model === 'MANAGED_HYBRID' && v.includedUsers === '') ctx.addIssue({ code: 'custom', path: ['includedUsers'], message: t('planForm.errors.integer') });
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, editing],
  );
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank });
  const features = useFieldArray({ control: form.control, name: 'features' });
  useEffect(() => {
    if (open) form.reset(plan ? toValues(plan) : blank);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, plan]);

  const save = useCodedMutation<Values>({
    resource: 'platform-pricing',
    quiet: true,
    codes: { PLAN_KEY_TAKEN: t('errors.PLAN_KEY_TAKEN') },
    successMessage: editing ? t('toast.planUpdated') : t('toast.planCreated'),
    mutationFn: (v) => {
      const translations = mergeTranslations(plan?.translations ?? null, v.tr);
      const body = {
        model: v.model, name: v.name.trim(), tagline: emptyToNull(v.tagline), description: emptyToNull(v.description), features: v.features.map((f) => f.value.trim()).filter(Boolean),
        includesSourceCode: v.includesSourceCode, whiteLabel: v.whiteLabel, maxInstallations: intOrNull(v.maxInstallations), maxUsers: intOrNull(v.maxUsers), includedUsers: v.model === 'MANAGED_HYBRID' ? intOrNull(v.includedUsers) : null, includedUpdateMonths: Number(v.includedUpdateMonths),
        supportLevel: emptyToNull(v.supportLevel), isFeatured: v.isFeatured, isActive: v.isActive, sortOrder: Number(v.sortOrder), translations,
      };
      if (editing) {
        // The plan model is fixed at creation (it decides which price kinds apply); the PATCH schema does not accept it.
        const { model: _m, ...patch } = body;
        return api(`/licensing/pricing/plans/${plan!.id}`, { method: 'PATCH', body: patch });
      }
      return api('/licensing/pricing/plans', { method: 'POST', body: { ...body, key: v.key.trim() } });
    },
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit((v) => save.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, FIELDS) }));
  const err = form.formState.errors;
  const sw = (name: 'includesSourceCode' | 'whiteLabel' | 'isFeatured' | 'isActive', label: string, hint?: string) => (
    <SwitchField label={label} hint={hint} checked={form.watch(name)} onCheckedChange={(v) => form.setValue(name, v, { shouldDirty: true })} />
  );

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('planForm.editTitle', { name: plan!.name }) : t('planForm.createTitle')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="plan-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="plan-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field id="pl-key" label={t('planForm.key')} hint={editing ? t('planForm.keyLocked') : t('planForm.keyHint')} required error={err.key?.message}>
          {(a) => <Input {...a} {...form.register('key')} readOnly={editing} autoComplete="off" placeholder="managed-business" className="font-mono text-xs" />}
        </Field>
        <Field id="pl-model" label={t('planForm.model')} error={err.model?.message}>
          {(a) => (
            <Select {...a} {...(editing ? { value: form.watch('model'), onChange: () => undefined, disabled: true } : form.register('model'))}>
              {PLAN_MODELS.map((m) => (
                <option key={m} value={m}>
                  {t(`model.${m}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="pl-name" label={t('planForm.name')} required error={err.name?.message}>
          {(a) => <Input {...a} {...form.register('name')} />}
        </Field>
        <Field id="pl-tagline" label={t('planForm.tagline')} optionalText={t('planForm.optional')} error={err.tagline?.message}>
          {(a) => <Input {...a} {...form.register('tagline')} />}
        </Field>
        <Field id="pl-desc" label={t('planForm.description')} optionalText={t('planForm.optional')} error={err.description?.message} className="sm:col-span-2">
          {(a) => <Textarea {...a} {...form.register('description')} rows={3} />}
        </Field>

        <fieldset className="space-y-2 sm:col-span-2">
          <legend className="text-sm font-medium">{t('planForm.features')}</legend>
          <p className="text-xs text-muted-foreground">{t('planForm.featuresHint')}</p>
          {features.fields.map((f, i) => (
            <div key={f.id} className="flex items-start gap-2">
              <Field id={`pl-feat-${i}`} label={t('planForm.featureN', { n: i + 1 })} error={err.features?.[i]?.value?.message} className="flex-1">
                {(a) => <Input {...a} {...form.register(`features.${i}.value` as const)} />}
              </Field>
              <Button type="button" variant="ghost" size="sm" className="mt-7 h-11 shrink-0" onClick={() => features.remove(i)}>
                {tc('actions.remove')}
              </Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => features.append({ value: '' })} disabled={features.fields.length >= 50}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('planForm.addFeature')}
          </Button>
        </fieldset>

        <Field id="pl-maxinst" label={t('planForm.maxInstallations')} hint={t('planForm.blankMeansNone')} error={err.maxInstallations?.message}>
          {(a) => <Input {...a} {...form.register('maxInstallations')} inputMode="numeric" />}
        </Field>
        <Field id="pl-maxusers" label={t('planForm.maxUsers')} hint={t('planForm.blankMeansUnlimited')} error={err.maxUsers?.message}>
          {(a) => <Input {...a} {...form.register('maxUsers')} inputMode="numeric" />}
        </Field>
        {form.watch('model') === 'MANAGED_HYBRID' ? (
          <Field id="pl-incusers" label={t('planForm.includedUsers')} hint={t('planForm.includedUsersHint')} required error={err.includedUsers?.message}>
            {(a) => <Input {...a} {...form.register('includedUsers')} inputMode="numeric" />}
          </Field>
        ) : null}
        <Field id="pl-updates" label={t('planForm.updateMonths')} required error={err.includedUpdateMonths?.message}>
          {(a) => <Input {...a} {...form.register('includedUpdateMonths')} inputMode="numeric" />}
        </Field>
        <Field id="pl-support" label={t('planForm.supportLevel')} optionalText={t('planForm.optional')} error={err.supportLevel?.message}>
          {(a) => <Input {...a} {...form.register('supportLevel')} placeholder="standard" />}
        </Field>
        <Field id="pl-sort" label={t('planForm.sortOrder')} required error={err.sortOrder?.message}>
          {(a) => <Input {...a} {...form.register('sortOrder')} inputMode="numeric" />}
        </Field>
        <div className="hidden sm:block" aria-hidden="true" />

        <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
          {sw('includesSourceCode', t('planForm.includesSourceCode'))}
          {sw('whiteLabel', t('planForm.whiteLabel'))}
          {sw('isFeatured', t('planForm.isFeatured'), t('planForm.isFeaturedHint'))}
          {sw('isActive', t('planForm.isActive'), t('planForm.isActiveHint'))}
        </div>

        <fieldset className="space-y-3 sm:col-span-2">
          <legend className="text-sm font-medium">{t('planForm.translations')}</legend>
          <p className="text-xs text-muted-foreground">{t('planForm.translationsHint')}</p>
          {LOCALES.map((l) => (
            <details key={l} className="rounded-lg border border-border px-3.5 py-2.5">
              <summary className="cursor-pointer text-sm font-semibold">{t(`planForm.lang.${l}`)}</summary>
              <div className="mt-3 grid gap-3">
                <Field id={`pl-tr-${l}-name`} label={t('planForm.name')} error={err.tr?.[l]?.name?.message}>
                  {(a) => <Input {...a} {...form.register(`tr.${l}.name` as const)} />}
                </Field>
                <Field id={`pl-tr-${l}-tag`} label={t('planForm.tagline')} error={err.tr?.[l]?.tagline?.message}>
                  {(a) => <Input {...a} {...form.register(`tr.${l}.tagline` as const)} />}
                </Field>
                <Field id={`pl-tr-${l}-desc`} label={t('planForm.description')} error={err.tr?.[l]?.description?.message}>
                  {(a) => <Textarea {...a} {...form.register(`tr.${l}.description` as const)} rows={3} />}
                </Field>
              </div>
            </details>
          ))}
        </fieldset>
      </form>
    </FormSheet>
  );
}
