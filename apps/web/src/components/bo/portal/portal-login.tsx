'use client';

import { Suspense, useId, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { Notice } from './portal-ui';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { ApiError, api, errorKind, setAccessToken } from '@/lib/http';
import { SESSION_KEY, type SessionUser } from '@/lib/session';
import type { PortalBranding } from './portal-api';

interface LoginResponse {
  accessToken: string;
  user: SessionUser;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Shown after a password change (the profile page signs the user out and returns here with ?changed=1). */
function ChangedNotice() {
  const t = useTranslations('bo.portal.login');
  return useSearchParams().get('changed') === '1' ? <Notice tone="success">{t('changedNotice')}</Notice> : null;
}

/**
 * Customer sign-in for ONE organization. The API answers every failure (unknown email, wrong password, staff account,
 * customer of another organization) with the same 401, and so does this form: one neutral message.
 */
export function PortalLogin({ branding, slug }: { branding: PortalBranding; slug: string }) {
  const t = useTranslations('bo.portal.login');
  const qc = useQueryClient();
  const uid = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!EMAIL.test(email.trim())) next.email = email.trim() ? t('invalidEmail') : t('required');
    if (!password) next.password = t('required');
    setErrors(next);
    setFailure(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const res = await api<LoginResponse>(`/public/portal/${encodeURIComponent(slug)}/login`, { method: 'POST', auth: false, body: { email: email.trim(), password } });
      qc.removeQueries({ queryKey: ['bo'] }); // nothing of a previous user may stay cached
      setAccessToken(res.accessToken);
      qc.setQueryData(SESSION_KEY, res.user);
    } catch (err) {
      const kind = err instanceof ApiError ? errorKind(err) : 'generic';
      setFailure(kind === 'rateLimited' ? t('rateLimited') : kind === 'network' ? t('network') : kind === 'invalidCredentials' || kind === 'locked' ? t('invalid') : t('generic'));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md pt-4 sm:pt-10">
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
        <h1 className="font-display text-2xl font-extrabold">{t('title', { org: branding.name })}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('subtitle')}</p>
        <div aria-live="polite" className="mt-4 space-y-3 empty:hidden">
          <Suspense fallback={null}>
            <ChangedNotice />
          </Suspense>
          {failure ? <Notice tone="danger">{failure}</Notice> : null}
        </div>
        <form onSubmit={(e) => void submit(e)} noValidate className="mt-5 space-y-4">
          <Field id={`${uid}-email`} label={t('email')} error={errors.email} required>
            {(aria) => <Input {...aria} type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field id={`${uid}-password`} label={t('password')} error={errors.password} required>
            {(aria) => (
              <div className="relative">
                <Input {...aria} type={show ? 'text' : 'password'} autoComplete="current-password" className="pr-11" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button
                  type="button"
                  onClick={() => setShow((s) => !s)}
                  aria-label={show ? t('hidePassword') : t('showPassword')}
                  aria-pressed={show}
                  className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            )}
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? t('submitting') : t('submit')}
          </Button>
        </form>
        <p className="mt-5 text-xs text-muted-foreground">{t('noAccount', { org: branding.name })}</p>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('staffHint')}{' '}
          <Link href="/login" className="font-semibold text-brand-primary underline-offset-4 hover:underline">
            {t('staffLink')}
          </Link>
        </p>
      </div>
    </div>
  );
}
