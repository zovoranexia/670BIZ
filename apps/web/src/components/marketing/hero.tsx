'use client';

import { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { ArrowRight, CheckCircle2, PackageMinus, TicketCheck, UserPlus } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { DashboardPreview } from './dashboard-preview';
import { TryDemoButton } from './try-demo-button';

/**
 * Multi-layer parallax: background orbs (slowest), headline, dashboard preview,
 * and four floating cards (fastest) each translate at their own rate against the
 * scroll progress of the hero. All transforms collapse to 0 under reduced motion.
 */
export function Hero() {
  const t = useTranslations('hero');
  const ref = useRef<HTMLElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end start'] });
  const k = reduce ? 0 : 1;

  const orbA = useTransform(scrollYProgress, [0, 1], [0, 120 * k]);
  const orbB = useTransform(scrollYProgress, [0, 1], [0, -90 * k]);
  const grid = useTransform(scrollYProgress, [0, 1], [0, 60 * k]);
  const copy = useTransform(scrollYProgress, [0, 1], [0, -40 * k]);
  const copyOpacity = useTransform(scrollYProgress, [0, 0.7], [1, reduce ? 1 : 0.25]);
  const preview = useTransform(scrollYProgress, [0, 1], [0, -70 * k]);
  const previewScale = useTransform(scrollYProgress, [0, 1], [1, reduce ? 1 : 0.94]);
  const card1 = useTransform(scrollYProgress, [0, 1], [0, -160 * k]);
  const card2 = useTransform(scrollYProgress, [0, 1], [0, -240 * k]);
  const card3 = useTransform(scrollYProgress, [0, 1], [0, -120 * k]);
  const card4 = useTransform(scrollYProgress, [0, 1], [0, -200 * k]);

  const points = [t('point1'), t('point2'), t('point3')];

  return (
    <section ref={ref} className="relative overflow-hidden pb-16 pt-10 sm:pt-16 lg:pb-28" aria-labelledby="hero-title">
      {/* background layers */}
      <motion.div aria-hidden="true" style={{ y: grid }} className="pointer-events-none absolute inset-0 -z-10 opacity-60 [background-image:linear-gradient(rgb(var(--border)/0.6)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--border)/0.6)_1px,transparent_1px)] [background-size:56px_56px] [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)]" />
      <motion.div aria-hidden="true" style={{ y: orbA }} className="pointer-events-none absolute -left-32 top-0 -z-10 h-[420px] w-[420px] rounded-full bg-brand-primary/20 blur-[100px]" />
      <motion.div aria-hidden="true" style={{ y: orbB }} className="pointer-events-none absolute -right-24 top-24 -z-10 h-[360px] w-[360px] rounded-full bg-brand-accent/20 blur-[100px]" />

      <div className="container">
        <motion.div style={{ y: copy, opacity: copyOpacity }} className="mx-auto max-w-3xl text-center">
          <motion.p
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="mx-auto inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs font-semibold text-muted-foreground shadow-sm"
          >
            <span className="h-2 w-2 rounded-full bg-brand-accent" aria-hidden="true" />
            {t('eyebrow')}
          </motion.p>
          <motion.h1
            id="hero-title"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.05 }}
            className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-tight sm:text-5xl lg:text-6xl"
          >
            {t('title')} <span className="brand-gradient-text">{t('titleAccent')}</span>
          </motion.h1>
          <motion.p
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.12 }}
            className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg"
          >
            {t('subtitle')}
          </motion.p>
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.2 }}
            className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row"
          >
            <Button asChild size="lg" variant="accent">
              <Link href="/#pricing">
                {t('ctaPrimary')} <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href="/#estimator">{t('ctaSecondary')}</Link>
            </Button>
            <TryDemoButton size="lg" variant="ghost" />
          </motion.div>
          <ul className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {points.map((p) => (
              <li key={p} className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                {p}
              </li>
            ))}
          </ul>
        </motion.div>

        {/* preview + floating cards */}
        <div className="relative mx-auto mt-14 max-w-5xl [perspective:1400px] sm:mt-16">
          <motion.div style={{ y: preview, scale: previewScale }} initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.3 }}>
            <DashboardPreview className="[transform:rotateX(2deg)]" />
          </motion.div>

          <FloatingCard style={{ y: card1 }} className="-left-4 top-[18%] lg:-left-14" icon={<CheckCircle2 className="h-5 w-5 text-success" />} title={t('floatPaid')} sub={t('floatPaidAmount')} />
          <FloatingCard style={{ y: card2 }} className="-right-4 top-[8%] lg:-right-12" icon={<UserPlus className="h-5 w-5 text-brand-primary" />} title={t('floatLead')} />
          <FloatingCard style={{ y: card3 }} className="-left-2 bottom-[10%] lg:-left-10" icon={<PackageMinus className="h-5 w-5 text-warning" />} title={t('floatStock')} />
          <FloatingCard style={{ y: card4 }} className="-right-2 bottom-[18%] lg:-right-14" icon={<TicketCheck className="h-5 w-5 text-info" />} title={t('floatTicket')} />
        </div>
      </div>
    </section>
  );
}

function FloatingCard({
  className,
  style,
  icon,
  title,
  sub,
}: {
  className: string;
  style: { y: ReturnType<typeof useTransform<number, number>> };
  icon: React.ReactNode;
  title: string;
  sub?: string;
}) {
  return (
    <motion.div
      style={style}
      aria-hidden="true"
      className={`glass absolute z-10 hidden items-center gap-3 rounded-xl px-4 py-3 shadow-lg md:flex ${className}`}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface">{icon}</span>
      <span className="text-left">
        <span className="block text-xs font-semibold text-foreground">{title}</span>
        {sub ? <span className="tabular block text-xs font-bold text-success">{sub}</span> : null}
      </span>
    </motion.div>
  );
}
