'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { Calculator, Check, FolderKanban, LifeBuoy, Package, Receipt, UserCog, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { SectionHeader, Section } from './section';

const GROUPS = [
  { key: 'accounting', icon: Calculator },
  { key: 'sales', icon: Receipt },
  { key: 'inventory', icon: Package },
  { key: 'crm', icon: Users },
  { key: 'work', icon: FolderKanban },
  { key: 'support', icon: LifeBuoy },
  { key: 'hrm', icon: UserCog },
] as const satisfies readonly { key: string; icon: LucideIcon }[];

type GroupKey = (typeof GROUPS)[number]['key'];

/** Interactive module explorer: a vertical tab list drives a detail panel. */
export function ModulesShowcase() {
  const t = useTranslations('modules');
  const [active, setActive] = useState<GroupKey>('accounting');
  const reduce = useReducedMotion();
  const current = GROUPS.find((g) => g.key === active)!;
  const Icon = current.icon;
  const bullets = t.raw(`groups.${active}.bullets`) as string[];

  return (
    <Section id="modules" aria-labelledby="modules-title">
      <SectionHeader id="modules-title" eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />

      <div className="mt-14 grid gap-6 lg:grid-cols-[320px_1fr]">
        <div role="tablist" aria-orientation="vertical" aria-label={t('title')} className="flex gap-2 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0">
          {GROUPS.map(({ key, icon: I }) => {
            const on = key === active;
            return (
              <button
                key={key}
                role="tab"
                id={`tab-${key}`}
                aria-selected={on}
                aria-controls="module-panel"
                onClick={() => setActive(key)}
                className={cn(
                  'flex shrink-0 items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  on ? 'border-brand-primary bg-brand-tint shadow-sm' : 'border-border bg-surface hover:border-border-strong',
                )}
              >
                <span className={cn('flex h-10 w-10 items-center justify-center rounded-lg', on ? 'bg-brand-primary text-brand-primary-fg' : 'bg-surface-sunken text-muted-foreground')}>
                  <I className="h-5 w-5" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-sm font-bold">{t(`groups.${key}.name`)}</span>
                  <span className="hidden text-xs text-muted-foreground sm:block">{t(`groups.${key}.tagline`)}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div id="module-panel" role="tabpanel" aria-labelledby={`tab-${active}`} className="min-h-[340px] rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          <AnimatePresence mode="wait">
            <motion.div
              key={active}
              initial={reduce ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? undefined : { opacity: 0, y: -8 }}
              transition={{ duration: 0.25 }}
            >
              <div className="flex items-center gap-4">
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-primary text-brand-primary-fg">
                  <Icon className="h-7 w-7" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-display text-2xl font-extrabold">{t(`groups.${active}.name`)}</h3>
                  <p className="text-sm font-semibold text-brand-accent-strong">{t(`groups.${active}.tagline`)}</p>
                </div>
              </div>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground">{t(`groups.${active}.description`)}</p>
              <ul className="mt-6 grid gap-3 sm:grid-cols-2">
                {bullets.map((b) => (
                  <li key={b} className="flex items-start gap-2.5 rounded-lg bg-surface-sunken px-3.5 py-3 text-sm">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Section>
  );
}
