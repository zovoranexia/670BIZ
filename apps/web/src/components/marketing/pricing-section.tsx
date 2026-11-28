'use client';

import { useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Infinity as InfinityIcon, KeyRound, Server, X } from 'lucide-react';
import { annualSavingCents, type BillingInterval, type PlanDef } from '@670biz/shared';
import { Link } from '@/i18n/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/format';
import { planText, usePricingCatalog } from '@/lib/pricing-catalog';
import { CatalogState } from './catalog-state';
import { Reveal } from './reveal';
import { Section, SectionHeader } from './section';

export const ESTIMATE_EVENT = '670biz:estimate';

export function PricingSection() {
  const t = useTranslations('pricing');
  const [interval, setInterval] = useState<BillingInterval>('ANNUAL');
  const catalog = usePricingCatalog();
  const plans = catalog.data?.plans ?? [];
  const perpetual = plans.filter((p) => p.model === 'PERPETUAL_LICENSE');
  const managed = plans.filter((p) => p.model === 'MANAGED_HYBRID');

  if (!catalog.data || plans.length === 0) {
    return (
      <Section id="pricing" className="bg-surface-sunken/60" aria-labelledby="pricing-title">
        <SectionHeader id="pricing-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />
        <CatalogState error={catalog.isError || !!catalog.data} onRetry={() => void catalog.refetch()} />
      </Section>
    );
  }

  return (
    <Section id="pricing" className="bg-surface-sunken/60" aria-labelledby="pricing-title">
      <SectionHeader id="pricing-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />

      <Tabs defaultValue="perpetual" className="mt-12">
        <div className="flex justify-center">
          <TabsList className="max-w-full flex-col sm:flex-row">
            <TabsTrigger value="perpetual" className="w-full sm:w-auto">
              <KeyRound className="h-4 w-4" aria-hidden="true" /> {t('modelPerpetual')}
            </TabsTrigger>
            <TabsTrigger value="managed" className="w-full sm:w-auto">
              <Server className="h-4 w-4" aria-hidden="true" /> {t('modelManaged')}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="perpetual">
          <p className="mx-auto max-w-2xl text-center text-muted-foreground">{t('perpetualSummary')}</p>
          <div className="mx-auto mt-10 grid max-w-4xl gap-6 md:grid-cols-2">
            {perpetual.map((p, i) => (
              <Reveal key={p.key} delay={i * 0.08}>
                <PlanCard plan={p} interval={interval} />
              </Reveal>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="managed">
          <p className="mx-auto max-w-2xl text-center text-muted-foreground">{t('managedSummary')}</p>
          <div className="mt-8 flex justify-center">
            <IntervalToggle value={interval} onChange={setInterval} managed={managed} />
          </div>
          <div className="mx-auto mt-8 grid max-w-4xl gap-6 md:grid-cols-2">
            {managed.map((p, i) => (
              <Reveal key={p.key} delay={i * 0.08}>
                <PlanCard plan={p} interval={interval} />
              </Reveal>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      <Comparison />
    </Section>
  );
}

function IntervalToggle({ value, onChange, managed }: { value: BillingInterval; onChange: (v: BillingInterval) => void; managed: readonly PlanDef[] }) {
  const t = useTranslations('pricing');
  // The saving differs per plan (it grows with the plan), so the badge names the best one instead of misquoting a single plan.
  const saving = Math.max(0, ...managed.map(annualSavingCents));
  const opts: { v: BillingInterval; label: string }[] = [
    { v: 'MONTHLY', label: t('intervalMonthly') },
    { v: 'ANNUAL', label: t('intervalAnnual') },
  ];
  return (
    <div className="flex flex-wrap items-center justify-center gap-3">
      <div role="radiogroup" aria-label={t('hostingFee')} className="inline-flex rounded-xl border border-border bg-surface p-1">
        {opts.map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={value === o.v}
            onClick={() => onChange(o.v)}
            className={cn(
              'rounded-lg px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              value === o.v ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      {saving > 0 ? <Badge tone="success">{t('saveAnnualUpTo', { amount: formatCents(saving, { whole: true }) })}</Badge> : null}
    </div>
  );
}

function PlanCard({ plan, interval }: { plan: PlanDef; interval: BillingInterval }) {
  const t = useTranslations('pricing');
  const reduce = useReducedMotion();
  const locale = useLocale();
  const perpetual = plan.model === 'PERPETUAL_LICENSE';
  const { name, tagline, features } = planText(plan, t, locale);
  const hosting = interval === 'MONTHLY' ? plan.hostingMonthlyCents : plan.hostingAnnualCents;

  const askQuote = () => {
    window.dispatchEvent(new CustomEvent(ESTIMATE_EVENT, { detail: { planKey: plan.key, interval } }));
    document.getElementById('estimator')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <article
      className={cn(
        'relative flex h-full flex-col rounded-2xl border bg-surface p-7 shadow-sm transition-shadow hover:shadow-md',
        plan.featured ? 'border-brand-primary ring-1 ring-brand-primary' : 'border-border',
      )}
    >
      {plan.featured ? <Badge tone="accent" className="absolute -top-3 left-7 bg-brand-accent-strong text-brand-accent-fg dark:bg-brand-accent dark:text-brand-accent-fg">{t('mostPopular')}</Badge> : null}
      <h3 className="font-display text-xl font-extrabold">{name}</h3>
      {tagline ? <p className="mt-1 text-sm text-muted-foreground">{tagline}</p> : null}

      {perpetual ? (
        <div className="mt-6">
          <p className="tabular font-display text-4xl font-extrabold">{formatCents(plan.licenseCents!, { whole: true })}</p>
          <p className="mt-1 text-sm font-medium text-muted-foreground">{t('oneTimePayment')}</p>
          {plan.renewalAnnualCents ? <p className="mt-3 text-xs text-muted-foreground">{t('renewal', { amount: formatCents(plan.renewalAnnualCents, { whole: true }) })}</p> : null}
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('setupFee')}</p>
            <p className="tabular font-display text-3xl font-extrabold">{formatCents(plan.setupCents!, { whole: true })}</p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('hostingFee')}</p>
            <p className="tabular font-display text-3xl font-extrabold">
              {formatCents(hosting!, { whole: true })}
              <span className="ml-1 text-sm font-semibold text-muted-foreground">{interval === 'MONTHLY' ? t('billedMonthly') : t('billedAnnually')}</span>
            </p>
          </div>
        </div>
      )}

      <ul className="mt-6 space-y-2.5 text-sm">
        <li className="flex items-center gap-2.5 font-semibold">
          {perpetual ? <InfinityIcon className="h-4 w-4 text-brand-primary" aria-hidden="true" /> : <Check className="h-4 w-4 text-success" aria-hidden="true" />}
          {perpetual ? t('unlimitedUsers') : t('includesUsers', { count: plan.includedUsers! })}
        </li>
        {perpetual ? (
          <li className="flex items-center gap-2.5 font-semibold">
            <Check className="h-4 w-4 text-success" aria-hidden="true" />
            {t('installations', { count: plan.maxInstallations! })}
          </li>
        ) : null}
        {features.map((f) => (
          <li key={f} className="flex items-start gap-2.5">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>{f}</span>
          </li>
        ))}
      </ul>

      <div className="mt-auto flex flex-col gap-2 pt-8">
        <Button asChild variant={plan.featured ? 'accent' : 'primary'} size="lg">
          <Link href={{ pathname: '/checkout', query: { plan: plan.key, ...(perpetual ? {} : { interval }) } }}>
            {perpetual ? t('buyNow') : t('chooseManaged')}
          </Link>
        </Button>
        <Button variant="ghost" onClick={askQuote}>
          {t('requestQuote')}
        </Button>
      </div>
    </article>
  );
}

function Comparison() {
  const t = useTranslations('pricing.compare');
  const rows = [
    ['payment', 'paymentPerpetual', 'paymentManaged'],
    ['source', 'yes', 'no'],
    ['whitelabel', 'yes', 'yes'],
    ['users', 'unlimited', 'usersManaged'],
    ['hosting', 'hostingPerpetual', 'hostingManaged'],
    ['backups', 'backupsPerpetual', 'backupsManaged'],
    ['setup', 'setupPerpetual', 'setupManaged'],
    ['updates', 'updatesPerpetual', 'updatesManaged'],
    ['support', 'supportPerpetual', 'supportManaged'],
  ] as const;

  const cell = (k: string) =>
    k === 'yes' ? (
      <span className="inline-flex items-center gap-1.5 font-semibold text-success"><Check className="h-4 w-4" aria-hidden="true" />{t('values.yes')}</span>
    ) : k === 'no' ? (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground"><X className="h-4 w-4" aria-hidden="true" />{t('values.no')}</span>
    ) : (
      t(`values.${k}` as never)
    );

  return (
    <div className="mx-auto mt-20 max-w-4xl">
      <h3 className="text-center font-display text-2xl font-extrabold">{t('title')}</h3>
      <div className="mt-8 overflow-x-auto rounded-2xl border border-border bg-surface">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-border bg-surface-sunken text-left">
              <th scope="col" className="px-5 py-3.5 font-semibold text-muted-foreground">{t('feature')}</th>
              <th scope="col" className="px-5 py-3.5 font-bold">{t('perpetual')}</th>
              <th scope="col" className="px-5 py-3.5 font-bold">{t('managed')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([row, a, b]) => (
              <tr key={row} className="border-b border-border last:border-0">
                <th scope="row" className="px-5 py-3.5 text-left font-medium">{t(`rows.${row}`)}</th>
                <td className="px-5 py-3.5">{cell(a)}</td>
                <td className="px-5 py-3.5">{cell(b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
