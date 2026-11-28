'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Globe, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/form';
import { useRouter } from '@/i18n/navigation';
import { api, ApiError } from '@/lib/http';
import { hubApi, type License } from '@/lib/hub-api';
import { formatDate, formatDateTime } from '@/lib/format';
import { EmptyState, PageHeader, QueryError, Skeleton, StatusBadge } from './hub-ui';

type BindError = 'invalidDomain' | 'duplicateDomain' | 'limitReached' | 'notActive';
/** API error code -> message key. Anything else falls back to the generic hub error. */
function bindErrorKey(e: unknown): BindError | null {
  if (!(e instanceof ApiError)) return null;
  switch (e.code) {
    case 'INVALID_DOMAIN':
    case 'VALIDATION_ERROR': return 'invalidDomain';
    case 'DOMAIN_ALREADY_ACTIVE': return 'duplicateDomain';
    case 'ACTIVATION_LIMIT_REACHED': return 'limitReached';
    case 'LICENSE_NOT_ACTIVE': return 'notActive';
    default: return null;
  }
}

function LicenseCard({ license }: { license: License }) {
  const t = useTranslations('hub.licenses');
  const tp = useTranslations('pricing');
  const te = useTranslations('hub.errors');
  const router = useRouter();
  const locale = useLocale();
  const qc = useQueryClient();
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The site's translated name for the standard plans; plans created in the backoffice show the name stored with them.
  const nameKey = `plans.${license.plan.key}.name` as never;
  const planName = tp.has(nameKey) ? tp(nameKey) : license.plan.name;
  const full = license.activeInstallations >= license.maxInstallations;
  const active = license.status === 'ACTIVE';

  const bind = useMutation({
    mutationFn: () => hubApi.bindDomain(license.id, domain),
    onSuccess: () => { setDomain(''); setError(null); void qc.invalidateQueries({ queryKey: ['hub'] }); },
    onError: (e: unknown) => { const k = bindErrorKey(e); setError(k ? t(k) : te('generic')); },
  });
  const unbind = useMutation({
    mutationFn: (id: string) => hubApi.unbindDomain(license.id, id),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ['hub'] }); },
    onError: () => setError(te('generic')),
  });
  const renew = useMutation({
    mutationFn: () => hubApi.renewLicense(license.id),
    onSuccess: (r) => router.push(`/pay/${r.payToken}`),
    onError: () => setError(te('generic')),
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(license.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard unavailable: ignore */ }
  };

  const facts = [
    [t('issued'), formatDate(license.issuedAt, locale)],
    [t('updatesUntil'), formatDate(license.updatesUntil, locale)],
    [t('supportUntil'), formatDate(license.supportUntil, locale)],
    [t('installations'), t('usedOf', { used: license.activeInstallations, max: license.maxInstallations })],
  ];

  return (
    <Card>
      <CardContent className="p-6 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">{t('plan')}</p>
            <h2 className="font-display text-xl font-extrabold">{planName}</h2>
          </div>
          <StatusBadge status={license.status} label={t(`statusValues.${license.status}`)} />
        </div>

        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-sunken px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t('key')}</p>
            <p className="truncate font-mono text-sm font-bold sm:text-base">{license.key}</p>
          </div>
          <Button variant="outline" size="sm" onClick={copy} aria-label={t('copyKey')}>
            {copied ? <Check className="h-4 w-4 text-success" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            <span aria-live="polite">{copied ? '✓' : ''}</span>
          </Button>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {facts.map(([k, v]) => (
            <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-0.5 text-sm font-semibold">{v}</dd></div>
          ))}
        </dl>

        <div className="mt-7 border-t border-border pt-6">
          <h3 className="flex items-center gap-2 text-sm font-bold"><Globe className="h-4 w-4 text-brand-primary" aria-hidden="true" />{t('domains')}</h3>
          {license.activations.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">{t('noDomains')}</p> : (
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
              {license.activations.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-sm font-semibold">{a.domain}</p>
                    <p className="text-xs text-muted-foreground">
                      {t('lastCheckIn')}: {a.lastCheckInAt ? formatDateTime(a.lastCheckInAt, locale) : '-'}{a.appVersion ? ` · v${a.appVersion}` : ''}{a.environment !== 'PRODUCTION' ? ` · ${t(`environments.${a.environment}`)}` : ''}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => unbind.mutate(a.id)} disabled={unbind.isPending} aria-label={`${t('deactivate')} ${a.domain}`}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> {t('deactivate')}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <form
            noValidate
            onSubmit={(e) => { e.preventDefault(); bind.mutate(); }}
            className="mt-4"
          >
            <label htmlFor={`dom-${license.id}`} className="sr-only">{t('addDomain')}</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id={`dom-${license.id}`}
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder={t('domainPlaceholder')}
                disabled={full || !active}
                aria-invalid={!!error}
                aria-describedby={`dom-help-${license.id}`}
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
              />
              <Button type="submit" disabled={!domain.trim() || full || !active || bind.isPending}>{bind.isPending ? '...' : t('addDomain')}</Button>
            </div>
            <p id={`dom-help-${license.id}`} role={error || full || !active ? 'alert' : undefined} className={error || full || !active ? 'mt-1.5 text-xs font-medium text-danger' : 'mt-1.5 text-xs text-muted-foreground'}>
              {error ?? (!active ? t('notActive') : full ? t('limitReached') : t('domainHelp'))}
            </p>
          </form>
        </div>

        {license.plan.model === 'PERPETUAL_LICENSE' && license.status !== 'REVOKED' ? (
          <div className="mt-6 flex justify-end">
            <Button variant="outline" size="sm" onClick={() => renew.mutate()} disabled={renew.isPending}>
              <RefreshCw className={renew.isPending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden="true" />{t('renew')}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Purchases made before the account existed are linked only after the owner of the e-mail confirms (see the API). */
function LinkPurchases() {
  const t = useTranslations('hub.licenses');
  const send = useMutation({ mutationFn: () => api('/auth/link-contacts/request', { method: 'POST', body: {} }) });
  return (
    <div className="mt-6 flex flex-col items-center gap-3 border-t border-border pt-6 text-sm">
      <p className="text-muted-foreground">{t('linkHint')}</p>
      {send.isSuccess ? (
        <p role="status" className="rounded-lg bg-success-soft px-3 py-2 font-medium text-success">{t('linkSent')}</p>
      ) : (
        <Button variant="outline" onClick={() => send.mutate()} disabled={send.isPending}>{send.isPending ? t('linkSending') : t('linkRequest')}</Button>
      )}
    </div>
  );
}

export function LicensesView() {
  const t = useTranslations('hub.licenses');
  const q = useQuery({ queryKey: ['hub', 'licenses'], queryFn: hubApi.licenses });
  return (
    <>
      <PageHeader title={t('title')} />
      <div className="space-y-6">
        {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Skeleton className="h-96" /> : q.data?.length ? q.data.map((l) => <LicenseCard key={l.id} license={l} />) : <EmptyState>{t('empty')}<LinkPurchases /></EmptyState>}
      </div>
    </>
  );
}
