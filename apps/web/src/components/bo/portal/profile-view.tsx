'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ErrorState, Skeleton, useApiMutation, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { LOCALES, LOCALE_LABELS, type Locale } from '@670biz/shared';
import { usePathname, useRouter } from '@/i18n/navigation';
import { ApiError, api } from '@/lib/http';
import { useAuthActions } from '@/lib/session';
import { Notice, PortalHeading } from './portal-ui';
import { PORTAL, usePortalPath, type PortalMe } from './portal-api';

interface DetailsForm {
  name: string;
  locale: Locale;
}
interface PasswordForm {
  currentPassword: string;
  newPassword: string;
  confirm: string;
}

function DetailsCard({ me }: { me: PortalMe }) {
  const t = useTranslations('bo.portal.profile');
  const uiLocale = useLocale() as Locale;
  const router = useRouter();
  const pathname = usePathname();
  const schema = useMemo(() => z.object({ name: z.string().trim().min(2, t('nameMin')).max(120), locale: z.enum(LOCALES) }), [t]);
  const known = (LOCALES as readonly string[]).includes(me.user.locale) ? (me.user.locale as Locale) : uiLocale;
  const form = useForm<DetailsForm>({ resolver: zodResolver(schema), defaultValues: { name: me.user.name, locale: known } });
  const { register, handleSubmit, reset, formState } = form;
  useEffect(() => reset({ name: me.user.name, locale: known }), [me.user.name, known, reset]);

  const save = useApiMutation<DetailsForm, PortalMe>({
    resource: PORTAL,
    mutationFn: (v) => api<PortalMe>('/portal/me', { method: 'PATCH', body: v }),
    successMessage: t('saved'),
    onSuccess: (_r, v) => {
      // The chosen language also becomes the language of this portal right away.
      if (v.locale !== uiLocale) router.replace(pathname, { locale: v.locale });
    },
  });

  return (
    <section aria-labelledby="details-heading" className="rounded-xl border border-border bg-surface p-5">
      <h2 id="details-heading" className="font-display text-lg font-bold">
        {t('details')}
      </h2>
      <form noValidate className="mt-4 space-y-4" onSubmit={handleSubmit((v) => save.mutate(v))}>
        <Field id="pf-name" label={t('name')} error={formState.errors.name?.message} required>
          {(aria) => <Input {...aria} autoComplete="name" maxLength={120} {...register('name')} />}
        </Field>
        <Field id="pf-email" label={t('email')} hint={t('emailHint', { org: me.organization.name })}>
          {(aria) => <Input {...aria} value={me.user.email} readOnly />}
        </Field>
        <Field id="pf-locale" label={t('language')}>
          {(aria) => (
            <Select {...aria} {...register('locale')}>
              {LOCALES.map((l) => (
                <option key={l} value={l} lang={l}>
                  {LOCALE_LABELS[l].native}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? t('saving') : t('save')}
        </Button>
      </form>
    </section>
  );
}

function PasswordCard() {
  const t = useTranslations('bo.portal.profile');
  const router = useRouter();
  const path = usePortalPath();
  const { logout } = useAuthActions();
  const [failure, setFailure] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z
        .object({
          currentPassword: z.string().min(1, t('wrongPassword')),
          newPassword: z.string().min(10, t('passwordRules')).max(128, t('passwordRules')).refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), t('passwordRules')),
          confirm: z.string(),
        })
        .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: t('passwordMismatch') }),
    [t],
  );
  const form = useForm<PasswordForm>({ resolver: zodResolver(schema), defaultValues: { currentPassword: '', newPassword: '', confirm: '' } });
  const { register, handleSubmit, formState } = form;

  const change = useApiMutation<PasswordForm>({
    resource: [],
    silentError: true,
    mutationFn: (v) => api('/auth/change-password', { method: 'POST', body: { currentPassword: v.currentPassword, newPassword: v.newPassword } }),
    onSuccess: async () => {
      // The API signs the account out everywhere after a password change: end this session and ask for the new password.
      router.replace(`${path('/login')}?changed=1`);
      await logout();
    },
  });

  return (
    <section aria-labelledby="password-heading" className="rounded-xl border border-border bg-surface p-5">
      <h2 id="password-heading" className="font-display text-lg font-bold">
        {t('password')}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('passwordHint')}</p>
      <form
        noValidate
        className="mt-4 space-y-4"
        onSubmit={handleSubmit((v) => {
          setFailure(null);
          change.mutate(v, {
            onError: (e) => setFailure(e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' ? t('wrongPassword') : e instanceof ApiError && e.code === 'WEAK_PASSWORD' ? t('weakPassword') : e instanceof ApiError && e.status < 500 && e.status > 0 ? e.message : t('failed')),
          });
        })}
      >
        <Field id="pw-current" label={t('currentPassword')} error={formState.errors.currentPassword?.message} required>
          {(aria) => <Input {...aria} type="password" autoComplete="current-password" {...register('currentPassword')} />}
        </Field>
        <Field id="pw-new" label={t('newPassword')} error={formState.errors.newPassword?.message} required>
          {(aria) => <Input {...aria} type="password" autoComplete="new-password" {...register('newPassword')} />}
        </Field>
        <Field id="pw-confirm" label={t('confirmPassword')} error={formState.errors.confirm?.message} required>
          {(aria) => <Input {...aria} type="password" autoComplete="new-password" {...register('confirm')} />}
        </Field>
        <div aria-live="polite">{failure ? <Notice tone="danger">{failure}</Notice> : null}</div>
        <Button type="submit" disabled={change.isPending}>
          {change.isPending ? t('changing') : t('changePassword')}
        </Button>
      </form>
    </section>
  );
}

export function PortalProfileView() {
  const t = useTranslations('bo.portal.profile');
  const me = useResource<PortalMe>(PORTAL, '/portal/me');
  const data = me.data;

  return (
    <>
      <PortalHeading title={t('title')} subtitle={t('subtitle')} />
      {me.error && !data ? (
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      ) : !data ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Skeleton className="h-72 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <div className="space-y-5">
            <DetailsCard me={data} />
            <section aria-labelledby="accounts-heading" className="rounded-xl border border-border bg-surface p-5">
              <h2 id="accounts-heading" className="font-display text-lg font-bold">
                {t('accounts')}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('accountsBody')}</p>
              <ul className="mt-3 divide-y divide-border text-sm">
                {data.contacts.map((c) => (
                  <li key={c.id} className="py-2">
                    <p className="font-semibold">{c.name}</p>
                    <p className="text-xs text-muted-foreground">{[c.code, c.email, c.phone].filter(Boolean).join(' · ')}</p>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="space-y-5">
            <PasswordCard />
            <section aria-labelledby="contact-heading" className="rounded-xl border border-border bg-surface p-5">
              <h2 id="contact-heading" className="font-display text-lg font-bold">
                {t('support')}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('supportBody', { org: data.organization.name })}</p>
              {data.organization.email || data.organization.phone ? <p className="mt-2 text-sm">{[data.organization.email, data.organization.phone].filter(Boolean).join(' · ')}</p> : null}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
