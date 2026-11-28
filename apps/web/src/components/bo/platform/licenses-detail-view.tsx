'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, Eye, EyeOff, Pencil } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import { ApiError, api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { CopyButton, Detail, PlatformError, Section, isoDay } from './platform-ui';
import { LICENSE_TONE, maskKey, type Activation, type LicenseDetail } from './licenses-shared';

type StatusAction = 'revoke' | 'suspend' | 'reactivate';

interface EditValues {
  maxInstallations: string;
  maxUsers: string;
  whiteLabel: boolean;
  updatesUntil: string;
  supportUntil: string;
  notes: string;
}

export function LicenseDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.platform.licenses');
  const ts = useTranslations('bo.platform.shared');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const errorMessage = useErrorMessage();
  const canUpdate = useCan('license:update');
  const canRevoke = useCan('license:revoke');
  const q = useResource<LicenseDetail>('platform', `/licensing/licenses/${id}`);
  const [showKey, setShowKey] = useState(false);
  const [editing, setEditing] = useState(false);
  const [statusAction, setStatusAction] = useState<StatusAction | null>(null);
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const l = q.data;

  const schema = z.object({
    maxInstallations: z.string().regex(/^\d+$/, tc('errors.invalidNumber')).refine((v) => Number(v) >= 1 && Number(v) <= 1000, tc('errors.invalidNumber')),
    maxUsers: z.string().regex(/^\d*$/, tc('errors.invalidNumber')).refine((v) => v === '' || Number(v) >= 1, tc('errors.invalidNumber')),
    whiteLabel: z.boolean(),
    updatesUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
    supportUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
    notes: z.string().max(2000),
  });
  const form = useForm<EditValues>({
    resolver: zodResolver(schema),
    values: l ? { maxInstallations: String(l.maxInstallations), maxUsers: l.maxUsers === null ? '' : String(l.maxUsers), whiteLabel: l.whiteLabel, updatesUntil: isoDay(l.updatesUntil), supportUntil: isoDay(l.supportUntil), notes: l.notes ?? '' } : undefined,
  });

  const save = useApiMutation<EditValues>({
    resource: 'platform',
    silentError: true,
    mutationFn: (v) =>
      api(`/licensing/licenses/${id}`, {
        method: 'PATCH',
        // The stored dates carry a time of day; re-sending an untouched (day-truncated) date would silently shorten them.
        body: {
          maxInstallations: Number(v.maxInstallations), maxUsers: v.maxUsers === '' ? null : Number(v.maxUsers), whiteLabel: v.whiteLabel, notes: v.notes.trim() ? v.notes.trim() : null,
          ...(l && v.updatesUntil === isoDay(l.updatesUntil) ? {} : { updatesUntil: v.updatesUntil }),
          ...(l && v.supportUntil === isoDay(l.supportUntil) ? {} : { supportUntil: v.supportUntil }),
        },
      }),
    successMessage: tc('toast.saved'),
    onSuccess: () => setEditing(false),
  });
  const setStatus = useApiMutation<{ action: StatusAction; reason: string }>({
    resource: 'platform',
    mutationFn: ({ action, reason: r }) => api(`/licensing/licenses/${id}/${action}`, { method: 'POST', body: r.trim() ? { reason: r.trim() } : {} }),
    successMessage: tc('toast.updated'),
    onSuccess: () => { setStatusAction(null); setReason(''); },
  });
  const deactivate = useApiMutation<string>({
    resource: 'platform',
    mutationFn: (activationId) => api(`/licensing/licenses/${id}/activations/${activationId}`, { method: 'DELETE' }),
    successMessage: t('activations.deactivated'),
  });

  if (q.error && !l) return <><PageHeader title={t('detail.title')} /><PlatformError error={q.error} onRetry={() => void q.refetch()} /></>;
  if (!l) return <div className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-64 w-full" /></div>;

  const reasonRequired = statusAction === 'revoke' || statusAction === 'suspend';
  const reasonInvalid = reasonRequired && reason.trim().length < 3;
  const available: StatusAction[] = l.status === 'REVOKED' ? [] : l.status === 'ACTIVE' ? ['suspend', 'revoke'] : l.status === 'PENDING' ? ['revoke'] : ['reactivate', 'revoke'];
  const prodUsed = l.activations.filter((a) => a.status === 'ACTIVE' && a.environment === 'PRODUCTION').length;
  const reg = form.register;
  const err = form.formState.errors;

  const submitEdit = form.handleSubmit(async (v) => {
    setFormError(null);
    try {
      await save.mutateAsync(v);
    } catch (e) {
      setFormError(e instanceof ApiError ? e.message : errorMessage(e));
    }
  });

  return (
    <div className="space-y-4">
      <Link href="/app/platform/licenses" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t('detail.back')}
      </Link>
      <PageHeader
        title={t('detail.heading', { plan: l.plan.name })}
        subtitle={l.contact.name}
        actions={
          <>
            <StatusBadge status={l.status} tone={LICENSE_TONE[l.status]} label={t(`status.${l.status}` as 'status.ACTIVE')} />
            {canUpdate && l.status !== 'REVOKED' ? <Button size="sm" variant="outline" onClick={() => { setFormError(null); setEditing(true); }}><Pencil className="h-4 w-4" aria-hidden="true" />{tc('actions.edit')}</Button> : null}
            {canRevoke ? available.map((a) => (
              <Button key={a} size="sm" variant={a === 'revoke' ? 'danger' : 'outline'} onClick={() => { setReason(''); setStatusAction(a); }}>{t(`actions.${a}`)}</Button>
            )) : null}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Section title={t('detail.key.title')}>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded-lg border border-border bg-surface-sunken px-3 py-2 font-mono text-sm" aria-live="polite">{showKey ? l.key : maskKey(l.key)}</code>
              <Button type="button" variant="outline" size="sm" className="h-8" aria-pressed={showKey} onClick={() => setShowKey((v) => !v)}>
                {showKey ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                {showKey ? t('detail.key.hide') : t('detail.key.show')}
              </Button>
              <CopyButton value={l.key} label={t('detail.key.copy')} />
            </div>
          </Section>

          <Section title={t('detail.limits.title')}>
            <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <Detail label={t('detail.limits.maxInstallations')}><span className="tabular">{prodUsed} / {l.maxInstallations}</span> <span className="text-xs text-muted-foreground">{t('detail.limits.productionUsed')}</span></Detail>
              <Detail label={t('detail.limits.maxUsers')}>{l.maxUsers ?? t('detail.limits.unlimited')}</Detail>
              <Detail label={t('detail.limits.whiteLabel')}><Badge tone={l.whiteLabel ? 'brand' : 'neutral'}>{l.whiteLabel ? ts('yes') : ts('no')}</Badge></Detail>
              <Detail label={t('detail.limits.updatesUntil')}>{formatDate(l.updatesUntil, locale)}</Detail>
              <Detail label={t('detail.limits.supportUntil')}>{formatDate(l.supportUntil, locale)}</Detail>
              <Detail label={t('detail.limits.downloads')}>{l._count.downloads}</Detail>
              <Detail label={t('detail.limits.notes')} className="sm:col-span-2"><span className="whitespace-pre-wrap">{l.notes || '-'}</span></Detail>
            </dl>
          </Section>

          <Section title={t('activations.title')}>
            <ActivationsTable activations={l.activations} canUpdate={canUpdate && l.status !== 'REVOKED'} busy={deactivate.isPending} onDeactivate={async (a) => { if (await confirm({ danger: true, title: t('activations.confirmTitle'), body: t('activations.confirmBody', { domain: a.domain }), confirmLabel: t('activations.deactivate') })) deactivate.mutate(a.id); }} />
          </Section>
        </div>

        <div className="space-y-4">
          <Section title={t('detail.overview')}>
            <dl className="space-y-2">
              <Detail label={ts('customer')}><Link href={`/app/crm/contacts/${l.contact.id}`} className="font-semibold text-brand-primary hover:underline">{l.contact.name}</Link>{l.contact.email ? <span className="block text-xs text-muted-foreground">{l.contact.email}</span> : null}</Detail>
              <Detail label={t('detail.plan')}>{l.plan.name} ({ts(`model.${l.plan.model}` as 'model.MANAGED_HYBRID')})</Detail>
              <Detail label={t('detail.order')}>{l.originOrder ? <Link href={`/app/platform/orders/${l.originOrder.id}`} className="font-semibold text-brand-primary hover:underline">{l.originOrder.number}</Link> : '-'}</Detail>
              <Detail label={t('detail.issuedAt')}>{formatDateTime(l.issuedAt, locale)}</Detail>
              <Detail label={t('detail.lastCheckIn')}>{l.lastCheckInAt ? formatDateTime(l.lastCheckInAt, locale) : t('detail.never')}</Detail>
              {l.revokedAt ? <Detail label={t('detail.revokedAt')}>{formatDateTime(l.revokedAt, locale)}</Detail> : null}
              {l.revokedReason ? <Detail label={t('detail.reason')}>{l.revokedReason}</Detail> : null}
            </dl>
          </Section>
        </div>
      </div>

      <FormSheet
        open={editing}
        onOpenChange={(v) => setEditing(v)}
        title={t('edit.title')}
        description={t('edit.description')}
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setEditing(false)}>{tc('actions.cancel')}</Button>
            <Button size="sm" type="submit" form="license-edit-form" disabled={save.isPending}>{tc('actions.save')}</Button>
          </>
        }
      >
        <form id="license-edit-form" onSubmit={(e) => void submitEdit(e)} className="space-y-4" noValidate>
          {formError ? <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{formError}</p> : null}
          <Field id="lic-max" label={t('detail.limits.maxInstallations')} error={err.maxInstallations?.message} hint={t('edit.maxHint', { used: prodUsed })} required>
            {(a) => <Input {...a} inputMode="numeric" {...reg('maxInstallations')} />}
          </Field>
          <Field id="lic-users" label={t('detail.limits.maxUsers')} error={err.maxUsers?.message} hint={t('edit.usersHint')}>
            {(a) => <Input {...a} inputMode="numeric" {...reg('maxUsers')} />}
          </Field>
          <div className="flex items-center gap-3">
            <Switch id="lic-wl" checked={form.watch('whiteLabel')} onCheckedChange={(v) => form.setValue('whiteLabel', v, { shouldDirty: true })} />
            <label htmlFor="lic-wl" className="text-sm font-medium">{t('detail.limits.whiteLabel')}</label>
          </div>
          <Field id="lic-upd" label={t('detail.limits.updatesUntil')} error={err.updatesUntil?.message} required>
            {(a) => <Input {...a} type="date" {...reg('updatesUntil')} />}
          </Field>
          <Field id="lic-sup" label={t('detail.limits.supportUntil')} error={err.supportUntil?.message} required>
            {(a) => <Input {...a} type="date" {...reg('supportUntil')} />}
          </Field>
          <Field id="lic-notes" label={t('detail.limits.notes')} error={err.notes?.message}>
            {(a) => <Textarea {...a} {...reg('notes')} />}
          </Field>
        </form>
      </FormSheet>

      <FormSheet
        open={statusAction !== null}
        onOpenChange={(v) => (v ? undefined : setStatusAction(null))}
        title={statusAction ? t(`actions.${statusAction}`) : ''}
        description={statusAction ? t(`actions.${statusAction}Body`) : undefined}
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setStatusAction(null)}>{tc('actions.cancel')}</Button>
            <Button size="sm" variant={statusAction === 'revoke' ? 'danger' : 'primary'} form="license-status-form" type="submit" disabled={setStatus.isPending || reasonInvalid}>{statusAction ? t(`actions.${statusAction}`) : ''}</Button>
          </>
        }
      >
        <form id="license-status-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (statusAction && !reasonInvalid) setStatus.mutate({ action: statusAction, reason }); }}>
          {statusAction === 'revoke' ? <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm">{t('actions.revokeWarning')}</p> : null}
          <Field id="lic-reason" label={t('actions.reason')} required={reasonRequired} optionalText={reasonRequired ? undefined : ts('optional')} hint={reasonRequired ? t('actions.reasonHint') : undefined} error={reasonRequired && reason.length > 0 && reasonInvalid ? t('actions.reasonHint') : undefined}>
            {(a) => <Textarea {...a} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </form>
      </FormSheet>
    </div>
  );
}

function ActivationsTable({ activations, canUpdate, busy, onDeactivate }: { activations: Activation[]; canUpdate: boolean; busy: boolean; onDeactivate: (a: Activation) => void }) {
  const t = useTranslations('bo.platform.licenses.activations');
  const ts = useTranslations('bo.platform.shared');
  const locale = useLocale();
  if (!activations.length) return <p className="text-sm text-muted-foreground">{t('none')}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[38rem] text-sm">
        <caption className="sr-only">{t('caption')}</caption>
        <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2">{t('domain')}</th>
            <th scope="col" className="px-3 py-2">{t('environment')}</th>
            <th scope="col" className="px-3 py-2">{t('status')}</th>
            <th scope="col" className="px-3 py-2">{t('version')}</th>
            <th scope="col" className="px-3 py-2">{t('activated')}</th>
            <th scope="col" className="px-3 py-2">{t('lastCheckIn')}</th>
            <th scope="col" className="px-3 py-2"><span className="sr-only">{t('actions')}</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {activations.map((a) => (
            <tr key={a.id}>
              <td className="px-3 py-2 font-mono text-xs font-semibold">{a.domain}</td>
              <td className="px-3 py-2">{ts(`env.${a.environment}` as 'env.PRODUCTION')}</td>
              <td className="px-3 py-2"><StatusBadge status={a.status} tone={a.status === 'ACTIVE' ? 'success' : 'neutral'} label={t(`state.${a.status}` as 'state.ACTIVE')} /></td>
              <td className="px-3 py-2 text-muted-foreground">{a.appVersion ?? '-'}</td>
              <td className="tabular px-3 py-2 text-muted-foreground">{formatDate(a.activatedAt, locale)}</td>
              <td className="tabular px-3 py-2 text-muted-foreground">{a.lastCheckInAt ? formatDate(a.lastCheckInAt, locale) : '-'}</td>
              <td className="px-3 py-2 text-right">
                {canUpdate && a.status === 'ACTIVE' ? <Button variant="outline" size="sm" className="h-8" disabled={busy} onClick={() => onDeactivate(a)}>{t('deactivate')}</Button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

