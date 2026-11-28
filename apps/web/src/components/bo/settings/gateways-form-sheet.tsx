'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { FormError, SwitchRow, useFormErrors } from './settings2-ui';
import { chooseDefault, credentialFieldsOf, isOnline, MANUAL_SETTING_KEYS, patchGateway, settingText, type CredentialField, type Gateway, type GatewayMode, type Provider } from './gateways-types';

interface BankAccount {
  id: string;
  name: string;
  bankName: string | null;
  currencyCode: string;
  isActive: boolean;
}

type Msg = (k: 'nameRequired' | 'currencyInvalid' | 'credentialsIncomplete' | 'credentialsRequired' | 'urlInvalid') => string;

const isHttpUrl = (v: string) => {
  try {
    return /^https?:$/.test(new URL(v).protocol);
  } catch {
    return false;
  }
};
export const parseCurrencies = (v: string) => v.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);

const schema = (m: Msg, provider: Provider, hasCredentials: boolean) =>
  z
    .object({
      displayName: z.string().trim().min(1, m('nameRequired')).max(80),
      mode: z.enum(['TEST', 'LIVE']),
      isActive: z.boolean(),
      isDefault: z.boolean(),
      currencies: z.string().max(200),
      bankAccountId: z.string(),
      instructions: z.string().max(2000),
      accountName: z.string().max(160),
      accountNumber: z.string().max(120),
      bankName: z.string().max(160),
      qrImageUrl: z.string().max(500),
      secretKey: z.string().max(500),
      webhookSecret: z.string().max(500),
      clientId: z.string().max(500),
      clientSecret: z.string().max(500),
      webhookId: z.string().max(500),
    })
    .superRefine((v, ctx) => {
      if (parseCurrencies(v.currencies).some((c) => !/^[A-Z]{3}$/.test(c))) ctx.addIssue({ code: 'custom', path: ['currencies'], message: m('currencyInvalid') });
      if (v.qrImageUrl.trim() && !isHttpUrl(v.qrImageUrl.trim())) ctx.addIssue({ code: 'custom', path: ['qrImageUrl'], message: m('urlInvalid') });
      const fields = credentialFieldsOf(provider);
      if (!fields.length) return;
      const filled = fields.filter((f) => v[f].trim());
      if (filled.length > 0 && filled.length < fields.length) {
        for (const f of fields) if (!v[f].trim()) ctx.addIssue({ code: 'custom', path: [f], message: m('credentialsIncomplete') });
      }
      if (filled.length === 0 && v.isActive && !hasCredentials) ctx.addIssue({ code: 'custom', path: [fields[0]!], message: m('credentialsRequired') });
    });
type FormValues = z.infer<ReturnType<typeof schema>>;

const empty = (): FormValues => ({
  displayName: '', mode: 'TEST', isActive: false, isDefault: false, currencies: '', bankAccountId: '', instructions: '', accountName: '', accountNumber: '', bankName: '', qrImageUrl: '',
  secretKey: '', webhookSecret: '', clientId: '', clientSecret: '', webhookId: '',
});

export function GatewayFormSheet({ open, onOpenChange, provider, gateway, all }: { open: boolean; onOpenChange: (o: boolean) => void; provider: Provider; gateway?: Gateway | null; all: Gateway[] }) {
  const t = useTranslations('bo.settings.gateways');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const baseId = useId();
  const [formError, setFormError] = useState<string | null>(null);
  const canBanks = useCan('bank_account:read');
  const banks = useResource<BankAccount[]>('bankaccounts', canBanks && open && !isOnline(provider) ? '/accounting/bank-accounts' : null);
  const hasCredentials = gateway?.hasCredentials ?? false;
  const credFields = credentialFieldsOf(provider);
  const providerName = t(`providers.${provider}`);

  const form = useForm<FormValues>({ resolver: zodResolver(schema((k) => t(`errors.${k}`), provider, hasCredentials)), defaultValues: empty() });
  const applyError = useFormErrors(form, { BANK_ACCOUNT_NOT_FOUND: t('codes.BANK_ACCOUNT_NOT_FOUND'), DUPLICATE: t('codes.DUPLICATE') });

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    form.reset(
      gateway
        ? {
            ...empty(),
            displayName: gateway.displayName,
            mode: gateway.mode,
            isActive: gateway.isActive,
            isDefault: gateway.isDefault,
            currencies: gateway.supportedCurrencies.join(', '),
            bankAccountId: gateway.bankAccountId ?? '',
            instructions: settingText(gateway, 'instructions'),
            accountName: settingText(gateway, 'accountName'),
            accountNumber: settingText(gateway, 'accountNumber'),
            bankName: settingText(gateway, 'bankName'),
            qrImageUrl: settingText(gateway, 'qrImageUrl'),
          }
        : { ...empty(), displayName: providerName },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, gateway?.id, provider]);

  const save = useApiMutation<FormValues, { id: string }>({
    resource: 'gateways',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: async (v) => {
      const body: Record<string, unknown> = {
        displayName: v.displayName.trim(),
        mode: v.mode,
        isActive: v.isActive,
        isDefault: v.isDefault,
        supportedCurrencies: parseCurrencies(v.currencies),
      };
      if (!isOnline(provider)) {
        body.bankAccountId = v.bankAccountId || null;
        const settings: Record<string, unknown> = { ...(gateway?.settings ?? {}) };
        for (const k of MANUAL_SETTING_KEYS) {
          const val = v[k].trim();
          if (val) settings[k] = val;
          else delete settings[k];
        }
        body.settings = settings;
      }
      // Secrets are write-only: only sent when the user typed new ones (the validator guarantees all fields are present).
      if (credFields.length && credFields.every((f) => v[f].trim())) body.credentials = Object.fromEntries(credFields.map((f) => [f, v[f].trim()]));

      const saved = gateway ? await patchGateway(gateway, body) : await api<Gateway>('/gateways', { method: 'POST', body: { provider, ...body } });
      if (v.isDefault) await chooseDefault({ id: saved.id, mode: v.mode, isActive: v.isActive }, all.filter((g) => g.id !== saved.id));
      return { id: saved.id };
    },
    onSuccess: () => onOpenChange(false),
  });

  const submit = form.handleSubmit(async (v) => {
    setFormError(null);
    if (v.mode === 'LIVE' && gateway?.mode !== 'LIVE' && isOnline(provider)) {
      const ok = await confirm({ title: t('live.title'), body: t('live.body', { name: v.displayName }), confirmLabel: t('live.action') });
      if (!ok) return;
    }
    save.mutate(v, { onError: (e) => setFormError(applyError(e)) });
  });

  const errors = form.formState.errors;
  const credLabel = (f: CredentialField) => t(`form.${f}`);

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => !save.isPending && onOpenChange(o)}
      title={gateway ? t('form.editTitle', { provider: providerName }) : t('form.createTitle', { provider: providerName })}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="gateway-form" disabled={save.isPending}>
            {t('form.submit')}
          </Button>
        </>
      }
    >
      <form id="gateway-form" noValidate className="space-y-5" onSubmit={(e) => void submit(e)}>
        <FormError message={formError} />
        <Field id={`${baseId}-name`} label={t('form.displayName')} hint={t('form.displayNameHint')} required error={errors.displayName?.message}>
          {(aria) => <Input {...aria} maxLength={80} autoComplete="off" {...form.register('displayName')} />}
        </Field>

        {isOnline(provider) ? (
          <Field id={`${baseId}-mode`} label={t('form.mode')} error={errors.mode?.message}>
            {(aria) => (
              <Select {...aria} {...form.register('mode')}>
                {(['TEST', 'LIVE'] as GatewayMode[]).map((m) => (
                  <option key={m} value={m}>
                    {m === 'TEST' ? t('form.modeTest') : t('form.modeLive')}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}

        <div className="space-y-2">
          <Controller control={form.control} name="isActive" render={({ field }) => <SwitchRow id={`${baseId}-active`} label={t('form.active')} checked={field.value} onCheckedChange={field.onChange} />} />
          <Controller control={form.control} name="isDefault" render={({ field }) => <SwitchRow id={`${baseId}-default`} label={t('form.isDefault')} checked={field.value} onCheckedChange={field.onChange} />} />
        </div>

        <Field id={`${baseId}-cur`} label={t('form.currencies')} hint={t('form.currenciesHint')} error={errors.currencies?.message}>
          {(aria) => <Input {...aria} autoComplete="off" placeholder="USD, EUR" {...form.register('currencies')} />}
        </Field>

        {!isOnline(provider) ? (
          <>
            {canBanks ? (
              <Field id={`${baseId}-bank`} label={t('form.bankAccount')} hint={t('form.bankAccountHint')} error={errors.bankAccountId?.message}>
                {(aria) => (
                  <Select {...aria} {...form.register('bankAccountId')}>
                    <option value="">{t('form.bankAccountNone')}</option>
                    {(banks.data ?? []).filter((b) => b.isActive || b.id === gateway?.bankAccountId).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.currencyCode})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
            <Field id={`${baseId}-instr`} label={t('form.instructions')} hint={t('form.instructionsHint')} error={errors.instructions?.message}>
              {(aria) => <Textarea {...aria} maxLength={2000} {...form.register('instructions')} />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id={`${baseId}-holder`} label={t('form.accountName')} error={errors.accountName?.message}>
                {(aria) => <Input {...aria} autoComplete="off" {...form.register('accountName')} />}
              </Field>
              <Field id={`${baseId}-number`} label={t('form.accountNumber')} error={errors.accountNumber?.message}>
                {(aria) => <Input {...aria} autoComplete="off" {...form.register('accountNumber')} />}
              </Field>
              <Field id={`${baseId}-bankname`} label={t('form.bankName')} error={errors.bankName?.message}>
                {(aria) => <Input {...aria} autoComplete="off" {...form.register('bankName')} />}
              </Field>
              <Field id={`${baseId}-qr`} label={t('form.qrImageUrl')} hint={t('form.qrImageUrlHint')} error={errors.qrImageUrl?.message}>
                {(aria) => <Input {...aria} type="url" inputMode="url" autoComplete="off" {...form.register('qrImageUrl')} />}
              </Field>
            </div>
          </>
        ) : (
          <fieldset className="space-y-4 rounded-xl border border-border p-4">
            <legend className="px-1.5 text-sm font-semibold">{t('form.credentials')}</legend>
            <p className="text-xs text-muted-foreground">{t('form.credentialsHint')}</p>
            {credFields.map((f) => (
              <Field key={f} id={`${baseId}-${f}`} label={credLabel(f)} hint={hasCredentials ? t('form.credentialsKeep') : undefined} error={errors[f]?.message}>
                {(aria) => <Input {...aria} type="password" autoComplete="new-password" spellCheck={false} placeholder={hasCredentials ? '••••••••' : undefined} {...form.register(f)} />}
              </Field>
            ))}
            {hasCredentials ? <p className="text-xs text-muted-foreground">{t('form.credentialsAll')}</p> : null}
          </fieldset>
        )}
      </form>
    </FormSheet>
  );
}
