'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Minus, Plus } from 'lucide-react';
import {
  PRICED_MODULES,
  USER_BLOCK_SIZE,
  estimate,
  getPlan,
  type AddonDef,
  type BillingInterval,
  type Catalog,
  type PlanModel,
} from '@670biz/shared';
import { Link } from '@/i18n/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Field, Input, Textarea } from '@/components/ui/form';
import { BrandLoader } from '@/components/brand/brand-loader';
import { submitQuoteRequest } from '@/lib/api';
import { quoteContactSchema, type QuoteContactValues } from '@/lib/schemas';
import { formatCents } from '@/lib/format';
import { addonName, planText, usePricingCatalog } from '@/lib/pricing-catalog';
import { CatalogState } from './catalog-state';
import { cn } from '@/lib/utils';
import { ESTIMATE_EVENT } from './pricing-section';
import { Section, SectionHeader } from './section';

type Step = 0 | 1 | 2;

export function Estimator({ standalone = false }: { standalone?: boolean }) {
  const catalog = usePricingCatalog();
  if (!catalog.data || catalog.data.plans.length === 0) {
    const Wrapper = standalone ? 'div' : Section;
    const props = standalone ? { className: 'container py-12' } : { id: 'estimator', 'aria-labelledby': 'estimator-title' };
    return (
      <Wrapper {...(props as object)}>
        <CatalogState error={catalog.isError || !!catalog.data} onRetry={() => void catalog.refetch()} />
      </Wrapper>
    );
  }
  return <EstimatorFlow standalone={standalone} catalog={catalog.data} />;
}

function EstimatorFlow({ standalone, catalog }: { standalone: boolean; catalog: Catalog }) {
  const t = useTranslations('estimator');
  const tp = useTranslations('pricing');
  const tc = useTranslations('common');
  const locale = useLocale();
  const reduce = useReducedMotion();

  const [step, setStep] = useState<Step>(0);
  // Start on the featured (else first) managed plan, falling back to whatever the catalog offers.
  const first = catalog.plans.find((p) => p.model === 'MANAGED_HYBRID' && p.featured) ?? catalog.plans.find((p) => p.model === 'MANAGED_HYBRID') ?? catalog.plans[0];
  const [model, setModel] = useState<PlanModel>(first?.model ?? 'MANAGED_HYBRID');
  const [planKey, setPlanKey] = useState(first?.key ?? '');
  const [interval, setInterval] = useState<BillingInterval>('ANNUAL');
  const [users, setUsers] = useState(25);
  const [modules, setModules] = useState<string[]>(['ACCOUNTING', 'SALES', 'INVENTORY']);
  const [addons, setAddons] = useState<Record<string, number>>({});
  const [done, setDone] = useState<{ reference: string; name: string; email: string } | null>(null);

  // "Request a quote" buttons on the pricing cards pre-select a plan.
  useEffect(() => {
    const onPick = (e: Event) => {
      const d = (e as CustomEvent<{ planKey: string; interval?: BillingInterval }>).detail;
      const plan = getPlan(d.planKey, catalog);
      if (!plan) return;
      setModel(plan.model);
      setPlanKey(plan.key);
      if (d.interval) setInterval(d.interval);
      setAddons({});
      setStep(0);
      setDone(null);
    };
    window.addEventListener(ESTIMATE_EVENT, onPick);
    return () => window.removeEventListener(ESTIMATE_EVENT, onPick);
  }, [catalog]);

  const plansForModel = catalog.plans.filter((p) => p.model === model);
  const plan = getPlan(planKey, catalog) ?? plansForModel[0];
  const availableAddons = catalog.addons.filter((a) => !a.appliesTo || a.appliesTo === model);
  const result = useMemo(() => estimate({ planKey: plan?.key ?? planKey, interval, userCount: users, addons }, catalog), [plan, planKey, interval, users, addons, catalog]);

  const form = useForm<QuoteContactValues>({
    resolver: zodResolver(quoteContactSchema((k) => t(`errors.${k as 'companyName'}`))),
    defaultValues: { companyName: '', contactName: '', email: '', phone: '', country: 'TL', industry: '', message: '', consent: false },
  });

  const send = useMutation({
    mutationFn: (v: QuoteContactValues) =>
      submitQuoteRequest({
        planKey,
        interval,
        userCount: users,
        modules,
        addons,
        companyName: v.companyName,
        contactName: v.contactName,
        email: v.email,
        phone: v.phone,
        country: v.country,
        industry: v.industry,
        message: v.message,
        locale,
      }),
    onSuccess: (r, v) => setDone({ reference: r.reference, name: v.contactName, email: v.email }),
  });

  const pickModel = (m: PlanModel) => {
    setModel(m);
    setPlanKey(catalog.plans.find((p) => p.model === m)?.key ?? '');
    setAddons({});
  };
  const toggleModule = (m: string) => setModules((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));
  const setAddon = (a: AddonDef, qty: number) =>
    setAddons((cur) => {
      const next = { ...cur };
      if (qty <= 0) delete next[a.key];
      else next[a.key] = Math.min(99, qty);
      return next;
    });

  const planName = plan ? planText(plan, tp, locale).name : '';
  const lineLabel = (l: (typeof result.lines)[number]): string => {
    if (l.kind === 'license') return t('lineLicense', { plan: planName });
    if (l.kind === 'setup') return t('lineSetup', { plan: planName });
    if (l.kind === 'hosting') return t('lineHosting', { plan: planName });
    if (l.kind === 'users') return t('lineUsers', { count: l.quantity });
    const a = catalog.addons.find((x) => x.key === l.ref);
    return (a ? addonName(a, t, locale) : l.ref) + (l.quantity > 1 ? ` × ${l.quantity}` : '');
  };

  const steps = [t('stepPlan'), t('stepScope'), t('stepContact')];
  const Wrapper = standalone ? 'div' : Section;
  const wrapperProps = standalone ? { className: 'container py-12' } : { id: 'estimator', 'aria-labelledby': 'estimator-title' };

  if (done) {
    return (
      <Wrapper {...(wrapperProps as object)}>
        <div className="mx-auto max-w-xl rounded-2xl border border-border bg-surface p-10 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-14 w-14 text-success" aria-hidden="true" />
          <h2 className="mt-5 font-display text-2xl font-extrabold">{t('successTitle')}</h2>
          <p className="mt-3 text-muted-foreground">{t('successBody', { name: done.name, reference: done.reference, email: done.email })}</p>
          <Button className="mt-8" variant="outline" onClick={() => { setDone(null); setStep(0); form.reset(); }}>
            {t('newEstimate')}
          </Button>
        </div>
      </Wrapper>
    );
  }

  return (
    <Wrapper {...(wrapperProps as object)}>
      <SectionHeader id="estimator-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />

      <div className="mt-12 grid gap-8 lg:grid-cols-[1fr_380px]">
        <div className="relative rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          {send.isPending ? <BrandLoader variant="overlay" label={t('sending')} /> : null}

          <ol className="mb-8 flex items-center gap-2" aria-label={t('progress')}>
            {steps.map((s, i) => (
              <li key={s} className="flex flex-1 items-center gap-2" aria-current={i === step ? 'step' : undefined}>
                <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold', i <= step ? 'bg-brand-primary text-brand-primary-fg' : 'bg-surface-sunken text-muted-foreground')}>
                  {i < step ? <Check className="h-4 w-4" aria-hidden="true" /> : i + 1}
                </span>
                <span className={cn('hidden text-sm font-semibold sm:block', i === step ? 'text-foreground' : 'text-muted-foreground')}>{s}</span>
                {i < steps.length - 1 ? <span className="h-px flex-1 bg-border" aria-hidden="true" /> : null}
              </li>
            ))}
          </ol>

          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={reduce ? false : { opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduce ? undefined : { opacity: 0, x: -16 }}
              transition={{ duration: 0.2 }}
            >
              {step === 0 && (
                <div className="space-y-7">
                  <fieldset>
                    <legend className="mb-3 text-sm font-semibold">{t('model')}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(['MANAGED_HYBRID', 'PERPETUAL_LICENSE'] as const).map((m) => (
                        <label key={m} className={cn('cursor-pointer rounded-xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-ring', model === m ? 'border-brand-primary bg-brand-tint' : 'border-border hover:border-border-strong')}>
                          <input type="radio" name="model" className="sr-only" checked={model === m} onChange={() => pickModel(m)} />
                          <span className="block text-sm font-bold">{m === 'MANAGED_HYBRID' ? tp('modelManaged') : tp('modelPerpetual')}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  <fieldset>
                    <legend className="mb-3 text-sm font-semibold">{t('plan')}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {plansForModel.map((p) => (
                        <label key={p.key} className={cn('cursor-pointer rounded-xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-ring', planKey === p.key ? 'border-brand-primary bg-brand-tint' : 'border-border hover:border-border-strong')}>
                          <input type="radio" name="plan" className="sr-only" checked={planKey === p.key} onChange={() => setPlanKey(p.key)} />
                          <span className="flex items-center justify-between">
                            <span className="font-bold">{planText(p, tp, locale).name}</span>
                            {p.featured ? <Badge tone="accent">{tp('mostPopular')}</Badge> : null}
                          </span>
                          <span className="tabular mt-1 block text-sm text-muted-foreground">
                            {p.licenseCents ? `${formatCents(p.licenseCents, { whole: true })} ${tc('oneTime')}` : `${formatCents(p.setupCents!, { whole: true })} + ${formatCents(p.hostingMonthlyCents!, { whole: true })}${tc('perMonth')}`}
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  {model === 'MANAGED_HYBRID' ? (
                    <>
                      <fieldset>
                        <legend className="mb-3 text-sm font-semibold">{t('billingInterval')}</legend>
                        <div className="inline-flex rounded-xl border border-border p-1">
                          {(['MONTHLY', 'ANNUAL'] as const).map((v) => (
                            <label key={v} className={cn('cursor-pointer rounded-lg px-4 py-2 text-sm font-semibold focus-within:ring-2 focus-within:ring-ring', interval === v ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground')}>
                              <input type="radio" name="interval" className="sr-only" checked={interval === v} onChange={() => setInterval(v)} />
                              {v === 'MONTHLY' ? tp('intervalMonthly') : tp('intervalAnnual')}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <div>
                        <label htmlFor="est-users" className="mb-1.5 block text-sm font-semibold">
                          {t('userCount')}: <span className="tabular text-brand-primary">{users}</span>
                        </label>
                        <input id="est-users" type="range" min={5} max={500} step={5} value={users} onChange={(e) => setUsers(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-[rgb(var(--brand-primary))]" aria-describedby="est-users-help" />
                        <p id="est-users-help" className="mt-1.5 text-xs text-muted-foreground">
                          {tp('includesUsers', { count: plan?.includedUsers ?? 0 })}. {t('userCountHelp', { size: USER_BLOCK_SIZE })}
                        </p>
                      </div>
                    </>
                  ) : null}
                </div>
              )}

              {step === 1 && (
                <div className="space-y-7">
                  <fieldset>
                    <legend className="text-sm font-semibold">{t('modules')}</legend>
                    <p className="mb-3 text-xs text-muted-foreground">{t('modulesHelp')}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {PRICED_MODULES.map((m) => (
                        <label key={m} className={cn('flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring', modules.includes(m) ? 'border-brand-primary bg-brand-tint font-semibold' : 'border-border')}>
                          <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" checked={modules.includes(m)} onChange={() => toggleModule(m)} />
                          {t(`moduleNames.${m}` as never)}
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  <fieldset>
                    <legend className="mb-3 text-sm font-semibold">{t('addons')}</legend>
                    <ul className="space-y-2.5">
                      {availableAddons.map((a) => {
                        const qty = addons[a.key] ?? 0;
                        return (
                          <li key={a.key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3.5">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold">{addonName(a, t, locale)}</p>
                              <p className="tabular text-xs text-muted-foreground">{formatCents(a.amountCents, { whole: true })} · {t(`perUnit.${a.unit}`)}</p>
                            </div>
                            {a.quantifiable ? (
                              <div className="flex items-center gap-1" role="group" aria-label={`${t('quantity')}: ${addonName(a, t, locale)}`}>
                                <Button type="button" variant="outline" size="icon" className="h-9 w-9" onClick={() => setAddon(a, qty - 1)} disabled={qty === 0} aria-label={tc('decrease')}>
                                  <Minus className="h-4 w-4" aria-hidden="true" />
                                </Button>
                                <output className="tabular w-8 text-center text-sm font-bold" aria-live="polite">{qty}</output>
                                <Button type="button" variant="outline" size="icon" className="h-9 w-9" onClick={() => setAddon(a, qty + 1)} aria-label={tc('increase')}>
                                  <Plus className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              </div>
                            ) : (
                              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                                <input type="checkbox" className="h-5 w-5 accent-[rgb(var(--brand-primary))]" checked={qty > 0} onChange={(e) => setAddon(a, e.target.checked ? 1 : 0)} />
                                <span className="sr-only">{addonName(a, t, locale)}</span>
                              </label>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </fieldset>
                </div>
              )}

              {step === 2 && (
                <form id="quote-form" noValidate onSubmit={form.handleSubmit((v) => send.mutate(v))} className="grid gap-5 sm:grid-cols-2">
                  <Field id="q-company" label={t('companyName')} required error={form.formState.errors.companyName?.message}>
                    {(a) => <Input {...a} autoComplete="organization" {...form.register('companyName')} />}
                  </Field>
                  <Field id="q-name" label={t('contactName')} required error={form.formState.errors.contactName?.message}>
                    {(a) => <Input {...a} autoComplete="name" {...form.register('contactName')} />}
                  </Field>
                  <Field id="q-email" label={t('email')} required error={form.formState.errors.email?.message}>
                    {(a) => <Input {...a} type="email" autoComplete="email" {...form.register('email')} />}
                  </Field>
                  <Field id="q-phone" label={t('phone')} optionalText={tc('optional')}>
                    {(a) => <Input {...a} type="tel" autoComplete="tel" {...form.register('phone')} />}
                  </Field>
                  <Field id="q-country" label={t('country')} optionalText={tc('optional')}>
                    {(a) => <CountrySelect {...a} placeholder="" autoComplete="country" {...form.register('country')} />}
                  </Field>
                  <Field id="q-industry" label={t('industry')} optionalText={tc('optional')}>
                    {(a) => <Input {...a} {...form.register('industry')} />}
                  </Field>
                  <Field id="q-message" label={t('message')} optionalText={tc('optional')} className="sm:col-span-2">
                    {(a) => <Textarea {...a} placeholder={t('messagePlaceholder')} {...form.register('message')} />}
                  </Field>
                  <div className="sm:col-span-2">
                    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[rgb(var(--brand-primary))]" aria-invalid={!!form.formState.errors.consent} {...form.register('consent')} />
                      {t('consent')}
                    </label>
                    {form.formState.errors.consent ? <p role="alert" className="mt-1.5 text-xs font-medium text-danger">{form.formState.errors.consent.message}</p> : null}
                    {send.isError ? <p role="alert" className="mt-3 text-sm font-medium text-danger">{t('errors.generic')}</p> : null}
                  </div>
                </form>
              )}
            </motion.div>
          </AnimatePresence>

          <div className="mt-8 flex items-center justify-between border-t border-border pt-6">
            <Button type="button" variant="ghost" onClick={() => setStep((s) => Math.max(0, s - 1) as Step)} disabled={step === 0}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {tc('back')}
            </Button>
            {step < 2 ? (
              <Button type="button" onClick={() => setStep((s) => (s + 1) as Step)}>
                {tc('next')} <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : (
              <Button type="submit" form="quote-form" variant="accent" disabled={send.isPending}>
                {send.isPending ? t('sending') : t('send')}
              </Button>
            )}
          </div>
        </div>

        {/* live summary */}
        <aside aria-label={t('summary')} className="lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm">
            <h3 className="font-display text-lg font-extrabold">{t('summary')}</h3>
            <ul className="mt-4 divide-y divide-border text-sm">
              {result.lines.map((l, i) => (
                <li key={`${l.kind}-${l.ref}-${i}`} className="flex items-start justify-between gap-3 py-2.5">
                  <span className="text-muted-foreground">{lineLabel(l)}</span>
                  <span className="tabular shrink-0 font-semibold">{formatCents(l.totalCents)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-4 space-y-2 rounded-xl bg-surface-sunken p-4 text-sm">
              <div className="flex justify-between"><dt className="font-medium">{t('dueUpFront')}</dt><dd className="tabular font-bold">{formatCents(result.oneTimeCents)}</dd></div>
              {result.recurringCents > 0 ? (
                <div className="flex justify-between"><dt className="font-medium">{result.interval === 'MONTHLY' ? t('recurringMonthly') : t('recurringAnnual')}</dt><dd className="tabular font-bold">{formatCents(result.recurringCents)}</dd></div>
              ) : null}
              <div className="flex justify-between border-t border-border pt-2 text-base"><dt className="font-bold">{t('firstYear')}</dt><dd className="tabular font-extrabold text-brand-primary">{formatCents(result.firstYearCents)}</dd></div>
            </dl>
            <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{tc('estimateDisclaimer')}</p>
            <div className="mt-4 text-center text-sm">
              <span className="text-muted-foreground">{t('or')} </span>
              <Link href={{ pathname: '/checkout', query: { plan: planKey, ...(model === 'MANAGED_HYBRID' ? { interval } : {}) } }} className="font-semibold text-brand-primary underline-offset-4 hover:underline">
                {t('checkoutDirect')}
              </Link>
            </div>
          </div>
        </aside>
      </div>
    </Wrapper>
  );
}

