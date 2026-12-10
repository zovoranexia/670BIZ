'use client';

import { motion, useReducedMotion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { BookOpenCheck, Check, RefreshCw, ShieldCheck, Store, TrendingUp, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/format';
import { Reveal } from './reveal';
import { Section, SectionHeader } from './section';

/**
 * "One sale, three views": the same POS sale is traced from the checkout, into the
 * auto-posted journal entry, and onto the owner's dashboard. The shared amount is
 * highlighted in every mock so the "same data" story reads at a glance.
 */
const SALE_REF = 'S-1042';
const SUBTOTAL = 6_000;
const TAX = 600;
const TOTAL = SUBTOTAL + TAX;

export function ParallaxShowcase() {
  const t = useTranslations('showcase');
  const reduce = useReducedMotion();

  const steps = [
    { icon: Store, role: t('step1Role'), title: t('step1Title'), body: t('step1Body'), layer: t('layerPos'), mock: <Pos /> },
    { icon: BookOpenCheck, role: t('step2Role'), title: t('step2Title'), body: t('step2Body'), layer: t('layerLedger'), mock: <Ledger /> },
    { icon: TrendingUp, role: t('step3Role'), title: t('step3Title'), body: t('step3Body'), layer: t('layerDashboard'), mock: <Dashboard /> },
  ];
  const proofs = [
    { icon: RefreshCw, label: t('proofAuto') },
    { icon: Zap, label: t('proofLive') },
    { icon: ShieldCheck, label: t('proofRoles') },
  ];

  return (
    <Section
      id="showcase"
      className="relative isolate overflow-hidden bg-brand-primary text-brand-primary-fg dark:bg-surface-raised dark:text-foreground"
      aria-labelledby="showcase-title"
    >
      {/* Backdrop: faint dot grid fading out toward the edges, plus two soft glows. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute inset-0 bg-[radial-gradient(rgb(255_255_255/0.09)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_70%_60%_at_50%_40%,black,transparent)]" />
        <div className="absolute -left-32 top-1/3 h-96 w-96 rounded-full bg-brand-accent/25 blur-[120px]" />
        <div className="absolute -right-24 bottom-0 h-80 w-80 rounded-full bg-sky-300/20 blur-[120px]" />
      </div>

      <div className="[&_h2]:text-inherit [&_p]:text-inherit [&_p]:opacity-80 [&_p:first-child]:text-orange-300 [&_p:first-child]:opacity-100">
        <SectionHeader id="showcase-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />
      </div>

      <div className="mt-8 flex justify-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-4 py-1.5 text-sm font-medium backdrop-blur">
          <span className="relative flex h-2 w-2" aria-hidden="true">
            {!reduce && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-accent opacity-75" />}
            <span className="relative inline-flex h-2 w-2 rounded-full bg-brand-accent" />
          </span>
          {t('trace', { ref: SALE_REF })}
        </span>
      </div>

      <ol className="relative mt-12 grid gap-10 lg:grid-cols-3 lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:gap-y-0">
        {/* Connector between the three step markers (desktop), with a dot travelling along it. */}
        <div aria-hidden="true" className="absolute left-[calc(16.67%+1.5rem)] right-[calc(16.67%+1.5rem)] top-6 hidden lg:block">
          <div className="h-px w-full bg-gradient-to-r from-white/10 via-white/35 to-white/10" />
          {!reduce && (
            <motion.span
              className="absolute -top-[3px] h-[7px] w-[7px] rounded-full bg-brand-accent shadow-[0_0_12px_3px_rgb(var(--brand-accent)/0.6)]"
              initial={{ left: '0%' }}
              animate={{ left: '100%' }}
              transition={{ duration: 3.2, ease: 'easeInOut', repeat: Infinity, repeatDelay: 0.8 }}
            />
          )}
        </div>

        {steps.map((s, i) => (
          <Reveal key={s.layer} as="li" delay={i * 0.12} className="relative flex flex-col lg:row-span-2 lg:grid lg:grid-rows-subgrid">
            {/* Subgrid keeps the text blocks and the mock windows aligned across the three columns. */}
            <div className="flex flex-col items-start lg:items-center lg:text-center">
              <span className="relative z-10 flex h-12 w-12 items-center justify-center rounded-full bg-[rgb(8_47_55)] ring-1 ring-white/25 dark:bg-surface-raised">
                <s.icon className="h-5 w-5 text-orange-300" aria-hidden="true" />
                <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-brand-accent-strong text-[10px] font-bold text-brand-accent-fg">
                  {i + 1}
                </span>
              </span>
              <p className="mt-4 text-xs font-bold uppercase tracking-widest text-orange-300">{s.role}</p>
              <h3 className="mt-1.5 font-display text-xl font-extrabold leading-snug">{s.title}</h3>
              <p className="mt-2 max-w-sm text-sm leading-relaxed opacity-80">{s.body}</p>
            </div>
            <Window title={s.layer} className="mt-6">
              {s.mock}
            </Window>
          </Reveal>
        ))}
      </ol>

      <ul className="mt-14 flex flex-wrap items-center justify-center gap-x-8 gap-y-3 border-t border-white/10 pt-8 text-sm">
        {proofs.map((p) => (
          <li key={p.label} className="flex items-center gap-2 opacity-90">
            <p.icon className="h-4 w-4 text-orange-300" aria-hidden="true" />
            {p.label}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Window({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <figure
      className={cn(
        'flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-surface text-foreground shadow-[0_24px_60px_-20px_rgb(0_0_0/0.55)] ring-1 ring-black/5 transition-transform duration-300 hover:-translate-y-1',
        className,
      )}
    >
      <figcaption className="flex items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2.5">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
          <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
          <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
        </span>
        <span className="ml-2 text-xs font-semibold text-muted-foreground">{title}</span>
      </figcaption>
      <div aria-hidden="true" className="flex-1 p-4">
        {children}
      </div>
    </figure>
  );
}

/** The amount shared by all three mocks. */
function Shared({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('tabular rounded-md bg-brand-accent/10 px-1.5 py-0.5 font-bold text-brand-accent-strong ring-1 ring-brand-accent/40', className)}>
      {children}
    </span>
  );
}

function Pos() {
  const t = useTranslations('showcase');
  const items = [['Arabica Coffee 1kg', 2, 1_800], ['Ceramic Mug', 2, 600], ['Branded T-Shirt', 1, 1_200]] as const;
  return (
    <div className="text-xs">
      <div className="mb-3 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-mono">{SALE_REF}</span>
        <span>Counter 1</span>
      </div>
      <ul className="space-y-1.5">
        {items.map(([n, q, p]) => (
          <li key={n} className="flex items-center justify-between rounded-lg bg-surface-sunken px-3 py-2">
            <span className="font-medium">
              <span className="text-muted-foreground">{q}×</span> {n}
            </span>
            <span className="tabular">{formatCents(q * p)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center justify-between border-t border-dashed border-border pt-3">
        <span className="text-sm font-bold">{t('total')}</span>
        <Shared className="text-sm">{formatCents(TOTAL)}</Shared>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-1.5">
        {['Cash', 'QR', 'Card'].map((m, i) => (
          <span
            key={m}
            className={cn(
              'rounded-lg py-1.5 text-center text-[11px] font-semibold',
              i === 0 ? 'bg-brand-accent-strong text-brand-accent-fg' : 'border border-border text-muted-foreground',
            )}
          >
            {m}
          </span>
        ))}
      </div>
      <p className="mt-2.5 flex items-center justify-center gap-1 text-[11px] font-medium text-success">
        <Check className="h-3 w-3" /> {t('paid')}
      </p>
    </div>
  );
}

function Ledger() {
  const t = useTranslations('showcase');
  const rows = [
    ['1010', 'Cash', TOTAL, 0],
    ['4010', 'Product Sales', 0, SUBTOTAL],
    ['2100', 'Tax Payable', 0, TAX],
  ] as const;
  return (
    <div className="text-xs">
      <div className="mb-3 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-mono">JE-2318 · {SALE_REF}</span>
        <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 font-semibold text-success">
          <Check className="h-3 w-3" /> {t('balanced')}
        </span>
      </div>
      <table className="w-full">
        <thead className="text-[11px] text-muted-foreground">
          <tr className="border-b border-border">
            <th className="py-1.5 text-left font-medium">Account</th>
            <th className="py-1.5 text-right font-medium">Dr</th>
            <th className="py-1.5 text-right font-medium">Cr</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([code, name, dr, cr]) => (
            <tr key={code} className="border-b border-border/60">
              <td className="py-2.5">
                <span className="mr-2 font-mono text-muted-foreground">{code}</span>
                {name}
              </td>
              <td className="py-2.5 text-right">{dr ? <Shared>{formatCents(dr)}</Shared> : null}</td>
              <td className="tabular py-2.5 text-right">{cr ? formatCents(cr) : ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            <td className="pt-2.5">{t('total')}</td>
            <td className="tabular pt-2.5 text-right">{formatCents(TOTAL)}</td>
            <td className="tabular pt-2.5 text-right">{formatCents(TOTAL)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Dashboard() {
  const t = useTranslations('showcase');
  const bars = [22, 30, 26, 41, 55, 48, 62, 58, 70, 66, 78, 88];
  return (
    <div className="flex h-full flex-col text-xs">
      <p className="text-[11px] font-medium text-muted-foreground">{t('todaySales')}</p>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="tabular font-display text-2xl font-extrabold">{formatCents(486_200)}</span>
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <Shared>+{formatCents(TOTAL)}</Shared> {t('thisSale')}
        </span>
      </div>
      <div className="mt-4 flex min-h-20 flex-1 items-end gap-1">
        {bars.map((h, i) => (
          <span
            key={i}
            style={{ height: `${h}%` }}
            className={cn('flex-1 rounded-t-sm', i === bars.length - 1 ? 'bg-brand-accent' : 'bg-brand-primary/25 dark:bg-brand-primary/35')}
          />
        ))}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-surface-sunken px-3 py-2">
          <p className="text-[10px] text-muted-foreground">{t('grossMargin')}</p>
          <p className="tabular mt-0.5 text-sm font-bold">41.8%</p>
        </div>
        <div className="rounded-lg bg-surface-sunken px-3 py-2">
          <p className="text-[10px] text-muted-foreground">{t('cashOnHand')}</p>
          <p className="tabular mt-0.5 text-sm font-bold">{formatCents(1_240_600)}</p>
        </div>
      </div>
    </div>
  );
}
