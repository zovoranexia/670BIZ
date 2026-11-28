'use client';

import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Banknote, CheckCircle2, CreditCard, Lock, QrCode, Smartphone, Wallet } from 'lucide-react';
import { estimate, getPlan, type BillingInterval } from '@670biz/shared';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Field, Input } from '@/components/ui/form';
import { BrandLoader } from '@/components/brand/brand-loader';
import { createOrder } from '@/lib/api';
import { ApiError } from '@/lib/http';
import { checkoutSchema, type CheckoutValues } from '@/lib/schemas';
import { formatCents } from '@/lib/format';
import { planText, usePricingCatalog } from '@/lib/pricing-catalog';
import { CatalogState } from './catalog-state';
import { cn } from '@/lib/utils';

const METHODS = [
  { key: 'card', icon: CreditCard },
  { key: 'paypal', icon: Wallet },
  { key: 'bank', icon: Banknote },
  { key: 'qr', icon: QrCode },
  { key: 'wallet', icon: Smartphone },
] as const;

export function CheckoutForm({ planKey, interval }: { planKey: string; interval: BillingInterval }) {
  const t = useTranslations('checkout');
  const tp = useTranslations('pricing');
  const tc = useTranslations('common');
  const te = useTranslations('estimator');
  const locale = useLocale();
  const catalog = usePricingCatalog();
  const plan = catalog.data ? getPlan(planKey, catalog.data) : undefined;
  // One key per checkout attempt: a double click or retry returns the same order instead of a second invoice.
  const idempotencyKey = useRef(typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ck-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [done, setDone] = useState<{ orderNumber: string; invoiceNumber: string; payToken: string; name: string } | null>(null);

  const form = useForm<CheckoutValues>({
    resolver: zodResolver(checkoutSchema((k) => t(`errors.${k as 'companyName'}`))),
    defaultValues: { companyName: '', contactName: '', email: '', phone: '', country: 'TL', taxId: '', domain: '', paymentMethod: 'card', terms: false },
  });

  const order = useMutation({
    mutationFn: (v: CheckoutValues) =>
      createOrder({
        planKey,
        interval: plan?.model === 'MANAGED_HYBRID' ? interval : undefined,
        companyName: v.companyName,
        contactName: v.contactName,
        email: v.email,
        phone: v.phone,
        country: v.country,
        taxId: v.taxId,
        domain: v.domain,
        paymentMethod: v.paymentMethod,
        locale,
        idempotencyKey: idempotencyKey.current,
      }),
    onSuccess: (r, v) => setDone({ ...r, name: v.contactName }),
  });

  // The API validates the host name (it also accepts URLs and strips them); show that failure on the field, not as a generic error.
  const domainInvalid = order.error instanceof ApiError && order.error.code === 'INVALID_DOMAIN';

  if (!catalog.data) {
    return (
      <div className="container py-24">
        <CatalogState error={catalog.isError} onRetry={() => void catalog.refetch()} />
      </div>
    );
  }
  if (!plan) {
    return (
      <div className="container py-24 text-center">
        <p className="text-lg text-muted-foreground">{t('empty')}</p>
        <Button asChild className="mt-6">
          <Link href="/#pricing">{tp('title')}</Link>
        </Button>
      </div>
    );
  }

  const result = estimate({ planKey, interval, userCount: 0, addons: {} }, catalog.data);
  const planName = planText(plan, tp, locale).name;
  const selected = form.watch('paymentMethod');

  if (done) {
    return (
      <div className="container py-16">
        <div className="mx-auto max-w-xl rounded-2xl border border-border bg-surface p-10 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-14 w-14 text-success" aria-hidden="true" />
          <h1 className="mt-5 font-display text-2xl font-extrabold">{t('successTitle')}</h1>
          <p className="mt-3 text-muted-foreground">{t('successBody', { name: done.name, order: done.orderNumber, invoice: done.invoiceNumber })}</p>
          <ol className="mx-auto mt-8 max-w-sm space-y-2 text-left text-sm">
            {[t('next1'), t('next2'), t('next3')].map((s, i) => (
              <li key={i} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-tint text-xs font-bold text-brand-primary">{i + 1}</span>
                <span className="text-muted-foreground">{s}</span>
              </li>
            ))}
          </ol>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Button asChild variant="accent">
              <Link href={`/pay/${done.payToken}`}>{t('payInvoice')}</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/client-hub">{t('goToHub')}</Link>
            </Button>
          </div>
          
        </div>
      </div>
    );
  }

  return (
    <div className="container py-12 sm:py-16">
      <header className="max-w-2xl">
        <h1 className="font-display text-3xl font-extrabold sm:text-4xl">{t('title')}</h1>
        <p className="mt-3 text-muted-foreground">{t('subtitle')}</p>
      </header>

      <form noValidate onSubmit={form.handleSubmit((v) => order.mutate(v))} className="relative mt-10 grid gap-8 lg:grid-cols-[1fr_380px]">
        {order.isPending ? <BrandLoader variant="overlay" label={t('placing')} /> : null}

        <div className="space-y-8">
          <section className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8" aria-labelledby="co-details">
            <h2 id="co-details" className="font-display text-lg font-extrabold">{t('stepDetails')}</h2>
            <div className="mt-6 grid gap-5 sm:grid-cols-2">
              <Field id="c-company" label={t('companyName')} required error={form.formState.errors.companyName?.message}>
                {(a) => <Input {...a} autoComplete="organization" {...form.register('companyName')} />}
              </Field>
              <Field id="c-name" label={t('contactName')} required error={form.formState.errors.contactName?.message}>
                {(a) => <Input {...a} autoComplete="name" {...form.register('contactName')} />}
              </Field>
              <Field id="c-email" label={t('email')} required error={form.formState.errors.email?.message}>
                {(a) => <Input {...a} type="email" autoComplete="email" {...form.register('email')} />}
              </Field>
              <Field id="c-phone" label={t('phone')} optionalText={tc('optional')}>
                {(a) => <Input {...a} type="tel" autoComplete="tel" {...form.register('phone')} />}
              </Field>
              <Field id="c-country" label={t('country')} required error={form.formState.errors.country?.message ? t('errors.country') : undefined}>
                {(a) => <CountrySelect {...a} autoComplete="country" {...form.register('country')} />}
              </Field>
              <Field id="c-tax" label={t('taxId')}>
                {(a) => <Input {...a} {...form.register('taxId')} />}
              </Field>
              {plan.model === 'PERPETUAL_LICENSE' ? (
                <Field id="c-domain" label={t('domain')} hint={t('domainHelp')} error={domainInvalid ? t('errors.domain') : undefined} className="sm:col-span-2">
                  {(a) => <Input {...a} placeholder="erp.yourcompany.com" inputMode="url" {...form.register('domain')} />}
                </Field>
              ) : null}
            </div>
          </section>

          <fieldset className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
            <legend className="px-1 font-display text-lg font-extrabold">{t('paymentMethod')}</legend>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {METHODS.map(({ key, icon: Icon }) => (
                <label key={key} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-ring', selected === key ? 'border-brand-primary bg-brand-tint' : 'border-border hover:border-border-strong')}>
                  <input type="radio" value={key} className="sr-only" {...form.register('paymentMethod')} />
                  <Icon className="mt-0.5 h-5 w-5 shrink-0 text-brand-primary" aria-hidden="true" />
                  <span>
                    <span className="block text-sm font-bold">{t(`methods.${key}`)}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{t(`methodHints.${key}`)}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" /> {t('secureNote')}
            </p>
          </fieldset>
        </div>

        <aside aria-label={t('orderSummary')} className="lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm">
            <h2 className="font-display text-lg font-extrabold">{t('orderSummary')}</h2>
            <div className="mt-4 flex items-start justify-between gap-3">
              <div>
                <p className="text-sm text-muted-foreground">{t('plan')}</p>
                <p className="font-bold">{plan.model === 'PERPETUAL_LICENSE' ? tp('modelPerpetual') : tp('modelManaged')}: {planName}</p>
              </div>
              <Link href="/#pricing" className="shrink-0 text-xs font-semibold text-brand-primary hover:underline">{t('changePlan')}</Link>
            </div>

            <ul className="mt-4 divide-y divide-border text-sm">
              {result.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 py-2.5">
                  <span className="text-muted-foreground">
                    {l.kind === 'license' ? te('lineLicense', { plan: planName }) : l.kind === 'setup' ? te('lineSetup', { plan: planName }) : te('lineHosting', { plan: planName })}
                    {l.kind === 'hosting' ? ` (${interval === 'MONTHLY' ? tp('billedMonthly') : tp('billedAnnually')})` : ''}
                  </span>
                  <span className="tabular shrink-0 font-semibold">{formatCents(l.totalCents)}</span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-2 rounded-xl bg-surface-sunken p-4 text-sm">
              <div className="flex justify-between"><dt className="font-medium">{te('dueUpFront')}</dt><dd className="tabular text-base font-extrabold text-brand-primary">{formatCents(result.oneTimeCents)}</dd></div>
              {result.recurringCents > 0 ? (
                <div className="flex justify-between"><dt className="text-muted-foreground">{interval === 'MONTHLY' ? te('recurringMonthly') : te('recurringAnnual')}</dt><dd className="tabular font-semibold">{formatCents(result.recurringCents)}</dd></div>
              ) : null}
            </dl>

            <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[rgb(var(--brand-primary))]" aria-invalid={!!form.formState.errors.terms} {...form.register('terms')} />
              {t('terms')}
            </label>
            {form.formState.errors.terms ? <p role="alert" className="mt-1.5 text-xs font-medium text-danger">{form.formState.errors.terms.message}</p> : null}
            {order.isError && !domainInvalid ? <p role="alert" className="mt-3 text-sm font-medium text-danger">{t('errors.generic')}</p> : null}

            <Button type="submit" variant="accent" size="lg" className="mt-5 w-full" disabled={order.isPending}>
              {order.isPending ? t('placing') : t('placeOrder')}
            </Button>
          </div>
        </aside>
      </form>
    </div>
  );
}
