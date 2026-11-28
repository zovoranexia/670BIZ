'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff } from 'lucide-react';
import { Link, useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { errorKind } from '@/lib/http';
import { useAuthActions } from '@/lib/session';
import { loginSchema, registerSchema, type LoginValues, type RegisterValues } from '@/lib/schemas';

function PasswordInput(props: React.ComponentProps<typeof Input> & { showLabel: string; hideLabel: string }) {
  const { showLabel, hideLabel, ...rest } = props;
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input {...rest} type={show ? 'text' : 'password'} className="pr-11" />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? hideLabel : showLabel}
        aria-pressed={show}
        className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
      </button>
    </div>
  );
}

export function LoginForm() {
  const t = useTranslations('auth');
  const router = useRouter();
  const { login } = useAuthActions();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema((k) => t(`errors.${k as 'email'}`))),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = async (v: LoginValues) => {
    setBusy(true);
    setFailure(null);
    try {
      const user = await login(v.email, v.password);
      if (user.role === 'CLIENT') router.push('/client-hub');
      else setNotice(t('backofficeSoon', { name: user.name }));
    } catch (e) {
      setFailure(t(`errors.${errorKind(e)}`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
      <Field id="l-email" label={t('email')} error={form.formState.errors.email?.message}>
        {(a) => <Input {...a} type="email" autoComplete="email" {...form.register('email')} />}
      </Field>
      <Field id="l-pass" label={t('password')} error={form.formState.errors.password?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="current-password" {...form.register('password')} />}
      </Field>
      <div className="text-right">
        <Link href="/login" className="text-sm font-semibold text-brand-primary hover:underline">{t('forgotPassword')}</Link>
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? t('signingIn') : t('signIn')}</Button>
      <p className="text-center text-sm text-muted-foreground">
        {t('noAccount')} <Link href="/register" className="font-semibold text-brand-primary hover:underline">{t('createAccount')}</Link>
      </p>
      {failure ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger">{failure}</p> : null}
      {notice ? <p role="status" className="rounded-lg bg-info-soft px-3 py-2 text-sm font-medium text-info">{notice}</p> : null}
    </form>
  );
}

export function RegisterForm() {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const { register } = useAuthActions();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema((k) => t(`errors.${k as 'email'}`))),
    defaultValues: { name: '', company: '', email: '', password: '', confirm: '' },
  });

  const onSubmit = async (v: RegisterValues) => {
    setBusy(true);
    setFailure(null);
    try {
      await register({ name: v.name, company: v.company || undefined, email: v.email, password: v.password, locale });
      router.push('/client-hub');
    } catch (e) {
      setFailure(t(`errors.${errorKind(e)}`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
      <Field id="r-name" label={t('fullName')} error={form.formState.errors.name?.message}>
        {(a) => <Input {...a} autoComplete="name" {...form.register('name')} />}
      </Field>
      <Field id="r-company" label={t('company')} optionalText={tc('optional')}>
        {(a) => <Input {...a} autoComplete="organization" {...form.register('company')} />}
      </Field>
      <Field id="r-email" label={t('email')} error={form.formState.errors.email?.message}>
        {(a) => <Input {...a} type="email" autoComplete="email" {...form.register('email')} />}
      </Field>
      <Field id="r-pass" label={t('password')} error={form.formState.errors.password?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('password')} />}
      </Field>
      <Field id="r-confirm" label={t('confirmPassword')} error={form.formState.errors.confirm?.message}>
        {(a) => <PasswordInput {...a} showLabel={t('showPassword')} hideLabel={t('hidePassword')} autoComplete="new-password" {...form.register('confirm')} />}
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? t('creating') : t('createAccount')}</Button>
      <p className="text-center text-sm text-muted-foreground">
        {t('haveAccount')} <Link href="/login" className="font-semibold text-brand-primary hover:underline">{t('signIn')}</Link>
      </p>
      {failure ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger">{failure}</p> : null}
    </form>
  );
}
