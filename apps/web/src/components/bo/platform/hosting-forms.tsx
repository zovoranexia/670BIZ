'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet, useConfirm } from '@/components/bo';
import { applyApiFieldErrors, dateInputToIso, emptyToNull, INT_RE, isoToDateInput, isoToLocalInput, isSafeStorageKey, localInputToIso, PCT_RE, SwitchField, trimDecimal, useCodedMutation } from './platform2-ui';

export const HOSTING_STATUSES = ['PROVISIONING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'] as const;
export const INSTANCE_STATUSES = ['PROVISIONING', 'ONLINE', 'DEGRADED', 'OFFLINE', 'MAINTENANCE', 'DECOMMISSIONED'] as const;
export type HostingStatus = (typeof HOSTING_STATUSES)[number];
export type InstanceStatus = (typeof INSTANCE_STATUSES)[number];

export interface Backup {
  id: string;
  status: 'SUCCESS' | 'FAILED';
  takenAt: string;
  sizeBytes: number | null;
  storageKey: string | null;
  retentionUntil: string | null;
  error: string | null;
}
export interface Instance {
  id: string;
  name: string;
  domain: string | null;
  ipAddress: string | null;
  region: string | null;
  provider: string | null;
  status: InstanceStatus;
  appVersion: string | null;
  lastHealthCheckAt: string | null;
  uptimePercent30d: string | null;
  lastBackupAt: string | null;
  sslExpiresAt: string | null;
  diskUsagePercent: string | null;
  cpuPercent: string | null;
  memoryPercent: string | null;
  notes: string | null;
  backups?: Backup[];
}
export interface HostingSub {
  id: string;
  number: string;
  contactId: string;
  status: HostingStatus;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  amount: string;
  currencyCode: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  slaTier: string | null;
  customDomain: string | null;
  contact: { id: string; name: string; email: string | null };
  plan: { key: string; name: string };
  instance: Instance | null;
  order?: { id: string; number: string; projectId: string | null } | null;
  recurringInvoice?: { id: string; status: string; nextRunDate: string | null; frequency: string } | null;
}

// ------------------------------------------------------------------ subscription

interface SubValues {
  status: HostingStatus;
  slaTier: string;
  customDomain: string;
  cancelAtPeriodEnd: boolean;
}

export function SubscriptionFormSheet({ open, onOpenChange, sub }: { open: boolean; onOpenChange: (o: boolean) => void; sub: HostingSub }) {
  const t = useTranslations('bo.platform.hosting');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const schema = useMemo(
    () =>
      z.object({
        status: z.enum(HOSTING_STATUSES),
        slaTier: z.string().trim().max(40, t('form.errors.slaTier')),
        customDomain: z.string().trim().max(253, t('form.errors.domain')),
        cancelAtPeriodEnd: z.boolean(),
      }),
    [t],
  );
  const toValues = (s: HostingSub): SubValues => ({ status: s.status, slaTier: s.slaTier ?? '', customDomain: s.customDomain ?? '', cancelAtPeriodEnd: s.cancelAtPeriodEnd });
  const form = useForm<SubValues>({ resolver: zodResolver(schema), defaultValues: toValues(sub) });
  useEffect(() => {
    if (open) form.reset(toValues(sub));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sub]);

  const save = useCodedMutation<SubValues>({
    resource: 'platform-hosting',
    quiet: true,
    codes: { SUBSCRIPTION_CANCELLED: t('errors.SUBSCRIPTION_CANCELLED') },
    successMessage: t('toast.subscriptionUpdated'),
    mutationFn: (v) => api(`/licensing/hosting/${sub.id}`, { method: 'PATCH', body: { status: v.status, slaTier: v.slaTier.trim(), customDomain: emptyToNull(v.customDomain), cancelAtPeriodEnd: v.cancelAtPeriodEnd } }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit(async (v) => {
    if (v.status !== sub.status && (v.status === 'SUSPENDED' || v.status === 'CANCELLED')) {
      const ok = await confirm({
        danger: v.status === 'CANCELLED',
        title: t(v.status === 'CANCELLED' ? 'confirm.cancelTitle' : 'confirm.suspendTitle', { number: sub.number }),
        body: t(v.status === 'CANCELLED' ? 'confirm.cancelBody' : 'confirm.suspendBody'),
        confirmLabel: t(v.status === 'CANCELLED' ? 'actions.cancelSubscription' : 'actions.suspend'),
      });
      if (!ok) return;
    }
    save.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, ['status', 'slaTier', 'customDomain', 'cancelAtPeriodEnd']) });
  });
  const err = form.formState.errors;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('form.subscriptionTitle', { number: sub.number })}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="hosting-sub-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="hosting-sub-form" onSubmit={submit} noValidate className="space-y-4">
        <Field id="hs-status" label={t('form.status')} error={err.status?.message}>
          {(a) => (
            <Select {...a} {...form.register('status')}>
              {HOSTING_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="hs-sla" label={t('form.slaTier')} hint={t('form.slaTierHint')} error={err.slaTier?.message}>
          {(a) => <Input {...a} {...form.register('slaTier')} autoComplete="off" placeholder="standard" />}
        </Field>
        <Field id="hs-domain" label={t('form.customDomain')} optionalText={t('form.optional')} error={err.customDomain?.message}>
          {(a) => <Input {...a} {...form.register('customDomain')} autoComplete="off" placeholder="erp.example.com" />}
        </Field>
        <SwitchField label={t('form.cancelAtPeriodEnd')} hint={t('form.cancelAtPeriodEndHint')} checked={form.watch('cancelAtPeriodEnd')} onCheckedChange={(v) => form.setValue('cancelAtPeriodEnd', v, { shouldDirty: true })} />
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------ instance

interface InstValues {
  name: string;
  domain: string;
  ipAddress: string;
  region: string;
  provider: string;
  status: InstanceStatus;
  appVersion: string;
  lastHealthCheckAt: string;
  uptimePercent30d: string;
  diskUsagePercent: string;
  cpuPercent: string;
  memoryPercent: string;
  sslExpiresAt: string;
  notes: string;
}
const INST_FIELDS = ['name', 'domain', 'ipAddress', 'region', 'provider', 'status', 'appVersion', 'lastHealthCheckAt', 'uptimePercent30d', 'diskUsagePercent', 'cpuPercent', 'memoryPercent', 'sslExpiresAt', 'notes'] as const;

const blankInstance: InstValues = {
  name: '', domain: '', ipAddress: '', region: '', provider: '', status: 'PROVISIONING', appVersion: '', lastHealthCheckAt: '', uptimePercent30d: '', diskUsagePercent: '', cpuPercent: '', memoryPercent: '', sslExpiresAt: '', notes: '',
};

/** Create (no `instance`) or edit the monitored instance of a hosting subscription. */
export function InstanceFormSheet({ open, onOpenChange, subscriptionId, instance }: { open: boolean; onOpenChange: (o: boolean) => void; subscriptionId: string; instance: Instance | null }) {
  const t = useTranslations('bo.platform.hosting');
  const tc = useTranslations('bo.common');
  const editing = !!instance;
  const pct = (msg: string) => z.string().trim().refine((v) => v === '' || (PCT_RE.test(v) && Number(v) <= 100), msg);
  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(120, t('instanceForm.errors.long')),
        domain: z.string().trim().max(253, t('instanceForm.errors.long')),
        ipAddress: z.string().trim().max(64, t('instanceForm.errors.long')),
        region: z.string().trim().max(60, t('instanceForm.errors.long')),
        provider: z.string().trim().max(60, t('instanceForm.errors.long')),
        status: z.enum(INSTANCE_STATUSES),
        appVersion: z.string().trim().max(40, t('instanceForm.errors.long')),
        lastHealthCheckAt: z.string(),
        uptimePercent30d: pct(t('instanceForm.errors.percent')),
        diskUsagePercent: pct(t('instanceForm.errors.percent')),
        cpuPercent: pct(t('instanceForm.errors.percent')),
        memoryPercent: pct(t('instanceForm.errors.percent')),
        sslExpiresAt: z.string(),
        notes: z.string().trim().max(2000, t('instanceForm.errors.notes')),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, tc],
  );
  const toValues = (i: Instance | null): InstValues =>
    i
      ? {
          name: i.name, domain: i.domain ?? '', ipAddress: i.ipAddress ?? '', region: i.region ?? '', provider: i.provider ?? '', status: i.status, appVersion: i.appVersion ?? '',
          lastHealthCheckAt: isoToLocalInput(i.lastHealthCheckAt), uptimePercent30d: trimDecimal(i.uptimePercent30d), diskUsagePercent: trimDecimal(i.diskUsagePercent), cpuPercent: trimDecimal(i.cpuPercent),
          memoryPercent: trimDecimal(i.memoryPercent), sslExpiresAt: isoToDateInput(i.sslExpiresAt), notes: i.notes ?? '',
        }
      : blankInstance;
  const form = useForm<InstValues>({ resolver: zodResolver(schema), defaultValues: toValues(instance) });
  useEffect(() => {
    if (open) form.reset(toValues(instance));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, instance]);

  const save = useCodedMutation<InstValues>({
    resource: 'platform-hosting',
    quiet: true,
    codes: { INSTANCE_EXISTS: t('errors.INSTANCE_EXISTS') },
    successMessage: editing ? t('toast.instanceUpdated') : t('toast.instanceCreated'),
    mutationFn: (v) => {
      const body = {
        name: v.name.trim(), domain: emptyToNull(v.domain), ipAddress: emptyToNull(v.ipAddress), region: emptyToNull(v.region), provider: emptyToNull(v.provider), status: v.status, appVersion: emptyToNull(v.appVersion),
        lastHealthCheckAt: localInputToIso(v.lastHealthCheckAt), uptimePercent30d: emptyToNull(v.uptimePercent30d), diskUsagePercent: emptyToNull(v.diskUsagePercent), cpuPercent: emptyToNull(v.cpuPercent),
        memoryPercent: emptyToNull(v.memoryPercent), sslExpiresAt: dateInputToIso(v.sslExpiresAt), notes: emptyToNull(v.notes),
      };
      return api(`/licensing/hosting/${subscriptionId}/instance`, { method: editing ? 'PATCH' : 'POST', body });
    },
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit((v) => save.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, INST_FIELDS) }));
  const err = form.formState.errors;
  const text = (id: string, name: keyof InstValues, label: string, extra: { hint?: string; required?: boolean; placeholder?: string; inputMode?: 'decimal' } = {}) => (
    <Field id={id} label={label} hint={extra.hint} required={extra.required} optionalText={extra.required ? undefined : t('form.optional')} error={err[name]?.message}>
      {(a) => <Input {...a} {...form.register(name)} autoComplete="off" placeholder={extra.placeholder} inputMode={extra.inputMode} />}
    </Field>
  );

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('instanceForm.editTitle') : t('instanceForm.createTitle')}
      description={t('instanceForm.description')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="hosting-instance-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="hosting-instance-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {text('hi-name', 'name', t('instanceForm.name'), { required: true })}
        <Field id="hi-status" label={t('instanceForm.status')} error={err.status?.message}>
          {(a) => (
            <Select {...a} {...form.register('status')}>
              {INSTANCE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`instanceStatus.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {text('hi-domain', 'domain', t('instanceForm.domain'), { placeholder: 'erp.example.com' })}
        {text('hi-ip', 'ipAddress', t('instanceForm.ip'))}
        {text('hi-region', 'region', t('instanceForm.region'))}
        {text('hi-provider', 'provider', t('instanceForm.provider'))}
        {text('hi-version', 'appVersion', t('instanceForm.appVersion'), { placeholder: '1.4.0' })}
        <Field id="hi-health" label={t('instanceForm.lastHealthCheck')} optionalText={t('form.optional')} error={err.lastHealthCheckAt?.message}>
          {(a) => <Input {...a} type="datetime-local" {...form.register('lastHealthCheckAt')} />}
        </Field>
        {text('hi-uptime', 'uptimePercent30d', t('instanceForm.uptime'), { hint: t('instanceForm.percentHint'), inputMode: 'decimal' })}
        {text('hi-cpu', 'cpuPercent', t('instanceForm.cpu'), { inputMode: 'decimal' })}
        {text('hi-mem', 'memoryPercent', t('instanceForm.memory'), { inputMode: 'decimal' })}
        {text('hi-disk', 'diskUsagePercent', t('instanceForm.disk'), { inputMode: 'decimal' })}
        <Field id="hi-ssl" label={t('instanceForm.sslExpires')} optionalText={t('form.optional')} error={err.sslExpiresAt?.message}>
          {(a) => <Input {...a} type="date" {...form.register('sslExpiresAt')} />}
        </Field>
        <Field id="hi-notes" label={t('instanceForm.notes')} optionalText={t('form.optional')} error={err.notes?.message} className="sm:col-span-2">
          {(a) => <Textarea {...a} {...form.register('notes')} rows={4} />}
        </Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------ backup

interface BackupValues {
  status: 'SUCCESS' | 'FAILED';
  takenAt: string;
  sizeBytes: string;
  storageKey: string;
  retentionUntil: string;
  error: string;
}
const blankBackup: BackupValues = { status: 'SUCCESS', takenAt: '', sizeBytes: '', storageKey: '', retentionUntil: '', error: '' };

export function BackupFormSheet({ open, onOpenChange, subscriptionId }: { open: boolean; onOpenChange: (o: boolean) => void; subscriptionId: string }) {
  const t = useTranslations('bo.platform.hosting');
  const tc = useTranslations('bo.common');
  const schema = useMemo(
    () =>
      z.object({
        status: z.enum(['SUCCESS', 'FAILED']),
        takenAt: z.string(),
        sizeBytes: z.string().trim().refine((v) => v === '' || (INT_RE.test(v) && Number.isSafeInteger(Number(v))), t('backupForm.errors.size')),
        storageKey: z.string().trim().refine((v) => v === '' || isSafeStorageKey(v), t('backupForm.errors.storageKey')),
        retentionUntil: z.string(),
        error: z.string().trim().max(500, t('backupForm.errors.error')),
      }),
    [t],
  );
  const form = useForm<BackupValues>({ resolver: zodResolver(schema), defaultValues: blankBackup });
  useEffect(() => {
    if (open) form.reset(blankBackup);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useCodedMutation<BackupValues>({
    resource: 'platform-hosting',
    quiet: true,
    successMessage: t('toast.backupRecorded'),
    mutationFn: (v) =>
      api(`/licensing/hosting/${subscriptionId}/instance/backups`, {
        method: 'POST',
        body: {
          status: v.status,
          ...(v.takenAt ? { takenAt: localInputToIso(v.takenAt) } : {}),
          ...(v.sizeBytes.trim() ? { sizeBytes: Number(v.sizeBytes) } : {}),
          ...(v.storageKey.trim() ? { storageKey: v.storageKey.trim() } : {}),
          ...(v.retentionUntil ? { retentionUntil: dateInputToIso(v.retentionUntil) } : {}),
          ...(v.status === 'FAILED' && v.error.trim() ? { error: v.error.trim() } : {}),
        },
      }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit((v) => save.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, ['status', 'takenAt', 'sizeBytes', 'storageKey', 'retentionUntil', 'error']) }));
  const err = form.formState.errors;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('backupForm.title')}
      description={t('backupForm.description')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="hosting-backup-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="hosting-backup-form" onSubmit={submit} noValidate className="space-y-4">
        <Field id="hb-status" label={t('backupForm.status')} error={err.status?.message}>
          {(a) => (
            <Select {...a} {...form.register('status')}>
              <option value="SUCCESS">{t('backupStatus.SUCCESS')}</option>
              <option value="FAILED">{t('backupStatus.FAILED')}</option>
            </Select>
          )}
        </Field>
        <Field id="hb-taken" label={t('backupForm.takenAt')} hint={t('backupForm.takenAtHint')} optionalText={t('form.optional')} error={err.takenAt?.message}>
          {(a) => <Input {...a} type="datetime-local" {...form.register('takenAt')} />}
        </Field>
        <Field id="hb-size" label={t('backupForm.size')} hint={t('backupForm.sizeHint')} optionalText={t('form.optional')} error={err.sizeBytes?.message}>
          {(a) => <Input {...a} {...form.register('sizeBytes')} inputMode="numeric" autoComplete="off" />}
        </Field>
        <Field id="hb-key" label={t('backupForm.storageKey')} optionalText={t('form.optional')} error={err.storageKey?.message}>
          {(a) => <Input {...a} {...form.register('storageKey')} autoComplete="off" className="font-mono text-xs" />}
        </Field>
        <Field id="hb-ret" label={t('backupForm.retentionUntil')} optionalText={t('form.optional')} error={err.retentionUntil?.message}>
          {(a) => <Input {...a} type="date" {...form.register('retentionUntil')} />}
        </Field>
        {form.watch('status') === 'FAILED' ? (
          <Field id="hb-error" label={t('backupForm.error')} optionalText={t('form.optional')} error={err.error?.message}>
            {(a) => <Textarea {...a} {...form.register('error')} rows={3} />}
          </Field>
        ) : null}
      </form>
    </FormSheet>
  );
}
