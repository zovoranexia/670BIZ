'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { TrendingUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/format';

/** Stylised, hand-drawn product preview (no screenshots to maintain or localise). */
const MONTHS = [38, 44, 41, 52, 49, 61, 58, 66, 72, 69, 80, 91];
const EXPENSES = [30, 33, 31, 36, 35, 41, 40, 44, 47, 46, 52, 55];

function path(values: number[], w: number, h: number, close = false) {
  const max = 100;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, h - (v / max) * h] as const);
  // Smooth cubic curve through the points
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    const cx = (x0 + x1) / 2;
    d += ` C${cx},${y0} ${cx},${y1} ${x1},${y1}`;
  }
  return close ? `${d} L${w},${h} L0,${h} Z` : d;
}

export function DashboardPreview({ className }: { className?: string }) {
  const t = useTranslations('dashboardPreview');
  const th = useTranslations('hero');
  const [hover, setHover] = useState<number | null>(null);
  const W = 520;
  const H = 150;
  const active = hover ?? MONTHS.length - 1;

  const kpis = [
    { label: t('revenue'), value: formatCents(8_142_000, { whole: true }), delta: '+12.4%' },
    { label: t('profit'), value: formatCents(2_931_000, { whole: true }), delta: '+8.1%' },
    { label: t('receivables'), value: formatCents(1_914_000, { whole: true }), delta: '-3.2%' },
  ];
  const invoices = [
    { n: 'INV-00042', c: 'Dili Trading Lda', a: 124_000, s: 'paid' as const },
    { n: 'INV-00041', c: 'Cafe Hera', a: 86_400, s: 'partial' as const },
    { n: 'INV-00040', c: 'Lorosae Foundation', a: 120_000, s: 'overdue' as const },
    { n: 'INV-00039', c: 'Same Hotel', a: 52_000, s: 'sent' as const },
  ];
  const tone = { paid: 'bg-success-soft text-success', partial: 'bg-warning-soft text-warning', overdue: 'bg-danger-soft text-danger', sent: 'bg-info-soft text-info' };

  return (
    <div
      className={cn('overflow-hidden rounded-2xl border border-border bg-surface shadow-lg', className)}
      role="img"
      aria-label={th('previewAlt')}
    >
      {/* window chrome */}
      <div className="flex items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-danger/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-warning/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-success/70" />
        <span className="ml-3 hidden h-5 flex-1 rounded-md bg-surface text-[10px] leading-5 text-muted-foreground sm:block">
          <span className="px-3">app.670biz.com / dashboard</span>
        </span>
      </div>

      <div className="grid grid-cols-[56px_1fr] sm:grid-cols-[168px_1fr]">
        {/* sidebar */}
        <div className="space-y-1.5 border-r border-border bg-surface-sunken/60 p-3">
          {[true, false, false, false, false, false].map((on, i) => (
            <div key={i} className={cn('flex items-center gap-2 rounded-lg px-2 py-2', on ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground')}>
              <span className={cn('h-3.5 w-3.5 shrink-0 rounded', on ? 'bg-brand-primary-fg/90' : 'bg-border-strong')} />
              <span className={cn('hidden h-2 rounded sm:block', on ? 'w-16 bg-brand-primary-fg/80' : 'w-14 bg-border-strong')} />
            </div>
          ))}
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
            {kpis.map((k) => (
              <div key={k.label} className="rounded-xl border border-border bg-surface p-3">
                <p className="truncate text-[10px] font-medium text-muted-foreground sm:text-xs">{k.label}</p>
                <p className="tabular mt-1 truncate text-sm font-bold sm:text-lg">{k.value}</p>
                <p className={cn('mt-0.5 flex items-center gap-1 text-[10px] font-semibold sm:text-xs', k.delta.startsWith('-') ? 'text-danger' : 'text-success')}>
                  <TrendingUp className={cn('h-3 w-3', k.delta.startsWith('-') && 'rotate-180')} aria-hidden="true" />
                  {k.delta}
                </p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-border p-3 sm:p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-semibold sm:text-sm">{t('cashflow')}</p>
              <p className="tabular text-xs text-muted-foreground">
                {t('thisMonth')}: <span className="font-semibold text-foreground">{formatCents(MONTHS[active]! * 100_000, { whole: true })}</span>
              </p>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full sm:h-36" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="dp-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="rgb(var(--chart-1))" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="rgb(var(--chart-1))" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={path(MONTHS, W, H, true)} fill="url(#dp-fill)" />
              <path d={path(MONTHS, W, H)} fill="none" stroke="rgb(var(--chart-1))" strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              <path d={path(EXPENSES, W, H)} fill="none" stroke="rgb(var(--chart-2))" strokeWidth="2" strokeLinecap="round" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
              {MONTHS.map((_, i) => (
                <rect
                  key={i}
                  x={(i * W) / (MONTHS.length - 1) - W / 24}
                  y={0}
                  width={W / 12}
                  height={H}
                  fill="transparent"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                />
              ))}
              <line x1={(active * W) / (MONTHS.length - 1)} x2={(active * W) / (MONTHS.length - 1)} y1="0" y2={H} stroke="rgb(var(--border-strong))" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>

          <div className="hidden rounded-xl border border-border sm:block">
            <p className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t('recentInvoices')}</p>
            <ul className="divide-y divide-border">
              {invoices.map((inv) => (
                <li key={inv.n} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                  <span className="font-mono text-muted-foreground">{inv.n}</span>
                  <span className="flex-1 truncate font-medium">{inv.c}</span>
                  <span className="tabular font-semibold">{formatCents(inv.a)}</span>
                  <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold', tone[inv.s])}>{t(inv.s)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
