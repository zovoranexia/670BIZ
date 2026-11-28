'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Ban, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { can, DataTable, FormSheet, PageHeader, StatusBadge, useApiMutation, useCan, useConfirm, useResource, type Column } from '@/components/bo';
import { ScopePicker } from './apikeys-scope-picker';
import { asPaged, FormError, Mono, SecretOnceDialog, useFormErrors, useNotifyError } from './settings2-ui';
import type { PermissionKey } from '@670biz/shared';

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  rateLimitPerMin: number | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
interface Created {
  id: string;
  key: string;
}

type KeyState = 'active' | 'revoked' | 'expired';
const stateOf = (k: ApiKey): KeyState => (k.revokedAt ? 'revoked' : k.expiresAt && new Date(k.expiresAt).getTime() < Date.now() ? 'expired' : 'active');
const endOfDay = (d: string) => new Date(`${d}T23:59:59`);

const schema = (m: (k: 'nameRequired' | 'scopesRequired' | 'expiryPast' | 'rateInvalid') => string) =>
  z.object({
    name: z.string().trim().min(1, m('nameRequired')).max(100, m('nameRequired')),
    scopes: z.array(z.string()).min(1, m('scopesRequired')),
    expiresAt: z.string().refine((v) => !v || endOfDay(v).getTime() > Date.now(), m('expiryPast')),
    rateLimitPerMin: z.string().refine((v) => !v || (/^\d{1,6}$/.test(v) && Number(v) >= 1 && Number(v) <= 100_000), m('rateInvalid')),
  });
type FormValues = z.infer<ReturnType<typeof schema>>;

export function ApiKeysView() {
  const t = useTranslations('bo.settings.apiKeys');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const { data: user } = useSession();
  const canManage = useCan('api_key:manage');
  const q = useResource<ApiKey[]>('apikeys', '/api-keys');
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const notify = useNotifyError();

  const available = useMemo(() => new Set((user?.permissions ?? []).filter((p) => can(user, p as PermissionKey))), [user]);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema((k) => t(`errors.${k}`))),
    defaultValues: { name: '', scopes: [], expiresAt: '', rateLimitPerMin: '' },
  });
  const applyError = useFormErrors(form);

  const create = useApiMutation<FormValues, { id: string }>({
    resource: 'apikeys',
    silentError: true,
    // The secret goes straight to component state: it is never part of the mutation result or the query cache.
    mutationFn: async (v) => {
      const res = await api<Created>('/api-keys', {
        method: 'POST',
        body: {
          name: v.name,
          scopes: v.scopes,
          ...(v.expiresAt ? { expiresAt: endOfDay(v.expiresAt).toISOString() } : {}),
          ...(v.rateLimitPerMin ? { rateLimitPerMin: Number(v.rateLimitPerMin) } : {}),
        },
      });
      setSecret(res.key);
      return { id: res.id };
    },
    onSuccess: () => {
      setCreating(false);
      form.reset();
    },
  });

  const revoke = useApiMutation<string>({ resource: 'apikeys', silentError: true, mutationFn: (id) => api(`/api-keys/${id}`, { method: 'DELETE' }), successMessage: t('toast.revoked') });

  const askRevoke = async (k: ApiKey) => {
    if (await confirm({ danger: true, title: t('revoke.title'), body: t('revoke.body', { name: k.name }), confirmLabel: t('revoke.action') })) revoke.mutate(k.id, { onError: notify });
  };

  const columns: Column<ApiKey>[] = [
    {
      key: 'name',
      header: t('columns.name'),
      cell: (k) => (
        <div className="min-w-0">
          <p className="truncate font-semibold">{k.name}</p>
          <p className="text-xs text-muted-foreground">{formatDate(k.createdAt, locale)}</p>
        </div>
      ),
    },
    { key: 'prefix', header: t('columns.prefix'), cell: (k) => <Mono>{k.prefix}_...</Mono>, hideBelow: 'sm' },
    { key: 'scopes', header: t('columns.scopes'), cell: (k) => <span className="tabular">{k.scopes.length}</span>, align: 'right', hideBelow: 'md' },
    { key: 'lastUsed', header: t('columns.lastUsed'), cell: (k) => (k.lastUsedAt ? formatDateTime(k.lastUsedAt, locale) : <span className="text-muted-foreground">{t('never')}</span>), hideBelow: 'lg' },
    { key: 'expires', header: t('columns.expires'), cell: (k) => (k.expiresAt ? formatDate(k.expiresAt, locale) : <span className="text-muted-foreground">{t('noExpiry')}</span>), hideBelow: 'md' },
    { key: 'status', header: t('columns.status'), cell: (k) => <StatusBadge status={stateOf(k).toUpperCase()} label={t(`status.${stateOf(k)}`)} /> },
    {
      key: 'actions',
      header: t('columns.actions'),
      align: 'right',
      cell: (k) =>
        canManage && stateOf(k) !== 'revoked' ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => void askRevoke(k)} aria-label={`${t('revoke.action')}: ${k.name}`} className="text-danger hover:text-danger">
            <Ban className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{t('revoke.action')}</span>
          </Button>
        ) : null,
    },
  ];

  const openCreate = () => {
    form.reset({ name: '', scopes: [], expiresAt: '', rateLimitPerMin: '' });
    setFormError(null);
    setCreating(true);
  };

  const newButton = canManage ? (
    <Button onClick={openCreate}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('new')}
    </Button>
  ) : null;

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={newButton} />
      <DataTable
        caption={t('caption')}
        columns={columns}
        data={asPaged(q.data)}
        loading={q.isLoading}
        fetching={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(k) => k.id}
        onPage={() => undefined}
        emptyTitle={t('emptyTitle')}
        emptyBody={t('emptyBody')}
        emptyAction={newButton}
      />

      <FormSheet
        open={creating}
        onOpenChange={(o) => !create.isPending && setCreating(o)}
        title={t('form.title')}
        description={t('form.description')}
        width="lg"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setCreating(false)} disabled={create.isPending}>
              {tc('actions.cancel')}
            </Button>
            <Button type="submit" form="apikey-form" disabled={create.isPending}>
              {t('form.submit')}
            </Button>
          </>
        }
      >
        <form
          id="apikey-form"
          noValidate
          className="space-y-5"
          onSubmit={form.handleSubmit((v) => {
            setFormError(null);
            create.mutate(v, { onError: (e) => setFormError(applyError(e)) });
          })}
        >
          <FormError message={formError} />
          <Field id="ak-name" label={t('form.name')} required error={form.formState.errors.name?.message}>
            {(aria) => <Input {...aria} placeholder={t('form.namePlaceholder')} autoComplete="off" maxLength={100} {...form.register('name')} />}
          </Field>
          <div>
            <p id="ak-scopes-label" className="mb-1.5 text-sm font-medium">
              {t('form.scopes')}
              <span className="ml-0.5 text-danger" aria-hidden="true">
                *
              </span>
            </p>
            <Controller
              control={form.control}
              name="scopes"
              render={({ field }) => <ScopePicker value={field.value} onChange={field.onChange} available={available} invalid={!!form.formState.errors.scopes} describedBy={form.formState.errors.scopes ? 'ak-scopes-error' : undefined} />}
            />
            {form.formState.errors.scopes ? (
              <p id="ak-scopes-error" role="alert" className="mt-1.5 text-xs font-medium text-danger">
                {form.formState.errors.scopes.message}
              </p>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="ak-expires" label={t('form.expires')} hint={t('form.expiresHint')} error={form.formState.errors.expiresAt?.message}>
              {(aria) => <Input {...aria} type="date" {...form.register('expiresAt')} />}
            </Field>
            <Field id="ak-rate" label={t('form.rateLimit')} hint={t('form.rateLimitHint')} error={form.formState.errors.rateLimitPerMin?.message}>
              {(aria) => <Input {...aria} inputMode="numeric" autoComplete="off" {...form.register('rateLimitPerMin')} />}
            </Field>
          </div>
        </form>
      </FormSheet>

      <SecretOnceDialog
        secret={secret}
        onDone={() => setSecret(null)}
        labels={{
          title: t('secret.title'),
          body: t('secret.body'),
          warning: t('secret.warning'),
          label: t('secret.label'),
          copy: t('secret.copy'),
          copied: t('secret.copied'),
          copyFailed: t('secret.copyFailed'),
          confirm: t('secret.confirm'),
          done: t('secret.done'),
        }}
      />
    </div>
  );
}
