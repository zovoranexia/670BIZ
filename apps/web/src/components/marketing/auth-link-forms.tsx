'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { api, ApiError, errorKind } from '@/lib/http';
import { useAuthActions } from '@/lib/session';
import { forgotSchema, inviteSchema, resetSchema, type ForgotValues, type InviteValues, type ResetValues } from '@/lib/schemas';
import { PasswordInput } from './auth-forms';

/**
 * Forms behind the links the API e-mails: password reset (/forgot-password, /reset-password?token=) and
 * team invitations (/accept-invite?token=). Without these pages those e-mails led to a 404.
 */
const alertClass = 'rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger';
const statusClass = 'rounded-lg bg-success-soft px-3 py-2 text-sm font-medium text-success';

type AuthT = ReturnType<typeof useTranslations<'auth'>>;

/** INVALID_TOKEN (used, expired or forged link) and WEAK_PASSWORD get their own wording; everything else the generic mapping. */
function failureMessage(t: AuthT, e: unknown): string {
  if (e instanceof ApiError && e.code === 'WEAK_PASSWORD') return t('errors.weakPassword');
  return t(`errors.${errorKind(e)}`);
}
const isInvalidToken = (e: unknown) => e instanceof ApiError && e.code === 'INVALID_TOKEN';

/** Step 1 of a reset. The API always answers 202 whether or not the e-mail exists, and so does this screen. */
export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm<ForgotValues>({ resolver: zodResolver(forgotSchema((k) => t(`errors.${k as 'email'}`))), defaultValues: { email: '' } });

  const onSubmit = async (v: ForgotValues) => {
    setBusy(true);
    setFailure(null);
    try {
      await api('/auth/forgot-password', { method: 'POST', auth: false, body: { email: v.email } });
      setSent(true);
    } catch (e) {
      setFailure(failureMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="space-y-5">
        <p role="status" className={statusClass}>{t('forgotSent')}</p>
        <Link href="/login" className="inline-block text-sm font-semibold text-brand-primary hover:underline">{t('backToSignIn')}</Link>
      </div>
    );
  }
  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
      <Field id="f-email" label={t('email')} error={form.formState.errors.email?.message}>
        {(a) => <Input {...a} type="email" autoComplete="email" {...form.register('email')} />}
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? t('sending') : t('sendReset')}</Button>
      <p className="text-center text-sm">
        <Link href="/login" className="font-semibold text-brand-primary hover:underline">{t('backToSignIn')}</Link>
      </p>
      {failure ? <p role="alert" className={alertClass}>{failure}</p> : null}
    </form>
  );
}

/** Step 2: the e-mailed link carries a single-use token, valid for one hour. */
export function ResetPasswordForm({ token }: { token: string }) {
  const t = useTranslations('auth');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [expired, setExpired] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm<ResetValues>({ resolver: zodResolver(resetSchema((k) => t(`errors.${k as 'email'}`))), defaultValues: { password: '', confirm: '' } });

  const onSubmit = async (v: ResetValues) => {
    setBusy(true);
    setFailure(null);
    try {
      await api('/auth/reset-password', { method: 'POST', auth: false, body: { token, password: v.password } });
      setDone(true);
    } catch (e) {
      if (isInvalidToken(e)) setExpired(true);
      else setFailure(failureMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="space-y-5">
        <p role="status" className={statusClass}>{t('resetDone')}</p>
        <Button asChild size="lg" className="w-full">
          <Link href="/login">{t('signIn')}</Link>
        </Button>
      </div>
    );
  }
  if (!token || expired) {
    return (
      <div className="space-y-5">
        <p role="alert" className={alertClass}>{t('resetInvalid')}</p>
        <Link href="/forgot-password" className="inline-block text-sm font-semibold text-brand-primary hover:underline">{t('requestNewLink')}</Link>
      </div>
    );
  }
  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
      <Field id="p-pass" label={t('newPassword')} hint={t('passwordHint')} error={form.formState.errors.password?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('password')} />}
      </Field>
      <Field id="p-confirm" label={t('confirmPassword')} error={form.formState.errors.confirm?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('confirm')} />}
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? t('resetting') : t('resetPassword')}</Button>
      {failure ? <p role="alert" className={alertClass}>{failure}</p> : null}
    </form>
  );
}

/** The link in a team invitation e-mail. A new account sets its name and password and lands in the backoffice. */
export function AcceptInviteForm({ token }: { token: string }) {
  const t = useTranslations('auth');
  const router = useRouter();
  const { acceptInvite } = useAuthActions();
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [existing, setExisting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm<InviteValues>({ resolver: zodResolver(inviteSchema((k) => t(`errors.${k as 'email'}`))), defaultValues: { name: '', password: '', confirm: '' } });

  const onSubmit = async (v: InviteValues) => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await acceptInvite({ token, name: v.name, password: v.password });
      if (res.signedIn) router.push('/app');
      else setExisting(true);
    } catch (e) {
      if (isInvalidToken(e)) setInvalid(true);
      else setFailure(failureMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (existing) {
    return (
      <div className="space-y-5">
        <p role="status" className={statusClass}>{t('inviteExisting')}</p>
        <Button asChild size="lg" className="w-full">
          <Link href="/login">{t('signIn')}</Link>
        </Button>
      </div>
    );
  }
  if (!token || invalid) {
    return (
      <div className="space-y-5">
        <p role="alert" className={alertClass}>{t('inviteInvalid')}</p>
        <Link href="/login" className="inline-block text-sm font-semibold text-brand-primary hover:underline">{t('backToSignIn')}</Link>
      </div>
    );
  }
  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
      <Field id="i-name" label={t('fullName')} error={form.formState.errors.name?.message}>
        {(a) => <Input {...a} autoComplete="name" {...form.register('name')} />}
      </Field>
      <Field id="i-pass" label={t('password')} hint={t('passwordHint')} error={form.formState.errors.password?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('password')} />}
      </Field>
      <Field id="i-confirm" label={t('confirmPassword')} error={form.formState.errors.confirm?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('confirm')} />}
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? t('joining') : t('acceptInvite')}</Button>
      <p className="text-center text-xs text-muted-foreground">{t('inviteExistingNote')}</p>
      {failure ? <p role="alert" className={alertClass}>{failure}</p> : null}
    </form>
  );
}

/**
 * The link in the "confirm your e-mail" message: connects purchases made as a guest with the same e-mail to the
 * account. It asks for an explicit click (instead of acting on page load) so a mail scanner or a double render
 * cannot spend the single-use token.
 */
export function LinkAccountConfirm({ token }: { token: string }) {
  const t = useTranslations('auth');
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(!token);
  const [failure, setFailure] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await api<{ linked: number }>('/auth/link-contacts', { method: 'POST', auth: false, body: { token } });
      setLinked(res.linked);
    } catch (e) {
      if (isInvalidToken(e)) setInvalid(true);
      else setFailure(failureMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (linked !== null) {
    return (
      <div className="space-y-5">
        <p role="status" className={statusClass}>{linked > 0 ? t('linkDone') : t('linkNothing')}</p>
        <Button asChild size="lg" className="w-full">
          <Link href="/client-hub">{t('openHub')}</Link>
        </Button>
      </div>
    );
  }
  if (invalid) {
    return (
      <div className="space-y-5">
        <p role="alert" className={alertClass}>{t('linkInvalid')}</p>
        <Link href="/client-hub" className="inline-block text-sm font-semibold text-brand-primary hover:underline">{t('openHub')}</Link>
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <Button type="button" size="lg" className="w-full" disabled={busy} onClick={() => void confirm()}>{busy ? t('linkWorking') : t('linkConfirm')}</Button>
      {failure ? <p role="alert" className={alertClass}>{failure}</p> : null}
    </div>
  );
}
