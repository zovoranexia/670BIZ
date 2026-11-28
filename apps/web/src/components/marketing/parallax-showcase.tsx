'use client';

import { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/format';
import { Section, SectionHeader } from './section';

/**
 * Three product screens stacked in depth. As the section scrolls through the
 * viewport each layer drifts at a different speed and angle, so they fan out.
 */
export function ParallaxShowcase() {
  const t = useTranslations('showcase');
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] });
  const k = reduce ? 0 : 1;

  const yBack = useTransform(scrollYProgress, [0, 1], [90 * k, -90 * k]);
  const yMid = useTransform(scrollYProgress, [0, 1], [150 * k, -150 * k]);
  const yFront = useTransform(scrollYProgress, [0, 1], [220 * k, -200 * k]);
  const rotBack = useTransform(scrollYProgress, [0, 1], [-4 * k, 2 * k]);
  const rotFront = useTransform(scrollYProgress, [0, 1], [4 * k, -2 * k]);
  const glow = useTransform(scrollYProgress, [0, 0.5, 1], [0.2, 0.6, 0.2]);

  return (
    <Section id="showcase" className="overflow-hidden bg-brand-primary text-brand-primary-fg dark:bg-surface-raised dark:text-foreground" aria-labelledby="showcase-title">
      <div className="[&_h2]:text-inherit [&_p]:text-inherit [&_p]:opacity-80 [&_p:first-child]:text-orange-300 [&_p:first-child]:opacity-100">
        <SectionHeader id="showcase-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />
      </div>

      <div ref={ref} className="relative mx-auto mt-16 h-[460px] max-w-5xl sm:h-[540px]">
        <motion.div aria-hidden="true" style={{ opacity: glow }} className="absolute left-1/2 top-1/2 h-72 w-72 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand-accent/40 blur-[110px]" />

        <Layer style={{ y: yBack, rotate: rotBack }} className="left-0 top-0 w-[80%] sm:w-[50%]" title={t('layerLedger')}>
          <Ledger />
        </Layer>
        <Layer style={{ y: yMid }} className="right-0 top-[24%] w-[80%] sm:w-[46%]" title={t('layerPipeline')}>
          <Pipeline />
        </Layer>
        <Layer style={{ y: yFront, rotate: rotFront }} className="bottom-0 left-[6%] w-[80%] sm:left-[26%] sm:w-[46%]" title={t('layerPos')}>
          <Pos />
        </Layer>
      </div>
    </Section>
  );
}

function Layer({ title, children, className, style }: { title: string; children: React.ReactNode; className: string; style: React.ComponentProps<typeof motion.div>['style'] }) {
  return (
    <motion.figure
      style={style}
      className={cn('absolute overflow-hidden rounded-2xl border border-border bg-surface text-foreground shadow-lg', className)}
    >
      <figcaption className="flex items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2.5 text-xs font-semibold text-muted-foreground">
        <span className="h-2 w-2 rounded-full bg-brand-accent" aria-hidden="true" />
        {title}
      </figcaption>
      <div aria-hidden="true">{children}</div>
    </motion.figure>
  );
}

function Ledger() {
  const rows = [
    ['1020', 'Bank', 1_240_000, 0],
    ['1100', 'Receivables', 0, 1_240_000],
    ['4010', 'Product Sales', 0, 450_000],
    ['2100', 'Tax Payable', 0, 45_000],
    ['1100', 'Receivables', 495_000, 0],
  ] as const;
  return (
    <table className="w-full text-[11px] sm:text-xs">
      <thead className="text-muted-foreground">
        <tr className="border-b border-border"><th className="px-3 py-2 text-left font-medium">#</th><th className="px-2 py-2 text-left font-medium">Account</th><th className="px-2 py-2 text-right font-medium">Dr</th><th className="px-3 py-2 text-right font-medium">Cr</th></tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-border/60 last:border-0">
            <td className="px-3 py-2 font-mono text-muted-foreground">{r[0]}</td>
            <td className="px-2 py-2">{r[1]}</td>
            <td className="tabular px-2 py-2 text-right">{r[2] ? formatCents(r[2]) : ''}</td>
            <td className="tabular px-3 py-2 text-right">{r[3] ? formatCents(r[3]) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Pipeline() {
  const cols = [
    { n: 'New', c: ['Suai Fisheries'] },
    { n: 'Qualified', c: ['Same Hotel', 'Ermera Agro'] },
    { n: 'Proposal', c: ['Maliana Rice'] },
  ];
  return (
    <div className="grid grid-cols-3 gap-2 p-3">
      {cols.map((col) => (
        <div key={col.n} className="rounded-lg bg-surface-sunken p-2">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{col.n}</p>
          <div className="space-y-1.5">
            {col.c.map((n) => (
              <div key={n} className="rounded-md border border-border bg-surface p-2 text-[11px] font-medium shadow-sm">
                {n}
                <div className="mt-1.5 h-1.5 w-2/3 rounded bg-border" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Pos() {
  const items = [['Arabica Coffee 1kg', 2, 1800], ['Ceramic Mug', 3, 600], ['Branded T-Shirt', 1, 1200]] as const;
  const total = items.reduce((s, [, q, p]) => s + q * p, 0);
  return (
    <div className="grid grid-cols-[1fr_auto] gap-3 p-3">
      <ul className="space-y-2 text-[11px] sm:text-xs">
        {items.map(([n, q, p]) => (
          <li key={n} className="flex items-center justify-between rounded-md bg-surface-sunken px-3 py-2">
            <span className="font-medium">{q} × {n}</span>
            <span className="tabular">{formatCents(q * p)}</span>
          </li>
        ))}
        <li className="flex items-center justify-between border-t border-border pt-2 text-sm font-bold">
          <span>Total</span><span className="tabular text-brand-primary">{formatCents(total)}</span>
        </li>
      </ul>
      <div className="flex flex-col justify-end gap-1.5">
        {['Cash', 'QR', 'Card'].map((m, i) => (
          <span key={m} className={cn('rounded-md px-3 py-1.5 text-center text-[11px] font-semibold', i === 0 ? 'bg-brand-accent-strong text-brand-accent-fg' : 'bg-surface-sunken')}>{m}</span>
        ))}
      </div>
    </div>
  );
}
