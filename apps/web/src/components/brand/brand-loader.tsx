'use client';

import { motion, useReducedMotion, type Variants } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * 670Biz signature loader, drawn from the official icon (logo-icon.svg): the tile
 * fades in, the three bars rise one after another, the orange growth arrow draws
 * along its path, then the mark breathes until dismissed. Geometry is a 1:1 copy
 * of the logo so it never drifts from the brand.
 *
 *   <BrandLoader />                                         inline, 64px
 *   <BrandLoader size={120} showLabel />                    hero-sized
 *   <BrandLoader variant="overlay" label="Generating PDF" />  covers a positioned parent
 *   <BrandLoader variant="fullscreen" />                    splash / route transition
 */
export type BrandLoaderProps = {
  size?: number;
  variant?: 'inline' | 'overlay' | 'fullscreen';
  /** Accessible caption (defaults to the translated "Loading 670Biz"). */
  label?: string;
  showLabel?: boolean;
  className?: string;
};

const EASE = [0.22, 1, 0.36, 1] as const;

export function BrandLoader({ size = 64, variant = 'inline', label, showLabel = false, className }: BrandLoaderProps) {
  const t = useTranslations('common');
  const reduce = useReducedMotion();
  const text = label ?? t('loadingLabel');

  const tile: Variants = {
    hidden: { opacity: 0, scale: 0.86 },
    show: { opacity: 1, scale: 1, transition: { duration: 0.45, ease: EASE } },
  };
  const bar = (i: number): Variants => ({
    hidden: { pathLength: 0, opacity: 0 },
    show: { pathLength: 1, opacity: 1, transition: { delay: 0.25 + i * 0.14, duration: 0.4, ease: EASE } },
  });
  const arrow: Variants = {
    hidden: { pathLength: 0, opacity: 0 },
    show: { pathLength: 1, opacity: 1, transition: { delay: 0.85, duration: 0.7, ease: EASE } },
  };

  const mark = (
    <motion.svg
      viewBox="0 0 120 120"
      width={size}
      height={size}
      role="img"
      aria-label={text}
      initial={reduce ? 'show' : 'hidden'}
      animate="show"
      className="overflow-visible"
    >
      <motion.g
        // Gentle breathing after the draw-in completes (skipped for reduced motion).
        animate={reduce ? undefined : { scale: [1, 1.04, 1] }}
        transition={reduce ? undefined : { delay: 1.7, duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
        style={{ transformOrigin: '60px 60px' }}
      >
        <motion.rect width="120" height="120" rx="28" fill="rgb(var(--logo-tile))" variants={tile} />
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="9">
          <motion.path d="M36 100 V80" stroke="rgb(var(--logo-bars))" variants={bar(0)} />
          <motion.path d="M60 100 V64" stroke="rgb(var(--logo-bars))" variants={bar(1)} />
          <motion.path d="M84 100 V48" stroke="rgb(var(--logo-bars))" variants={bar(2)} />
          <motion.path d="M24 54 L46 36 L62 48 L96 18" stroke="rgb(var(--logo-arrow))" variants={arrow} />
          <motion.path d="M82 18 H96 V32" stroke="rgb(var(--logo-arrow))" variants={arrow} />
        </g>
      </motion.g>
    </motion.svg>
  );

  const body = (
    <div className={cn('inline-flex flex-col items-center gap-3', className)} role="status" aria-live="polite">
      {mark}
      {showLabel || variant !== 'inline' ? (
        <span className="text-sm font-medium text-muted-foreground">{text}</span>
      ) : (
        <span className="sr-only">{text}</span>
      )}
    </div>
  );

  if (variant === 'inline') return body;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className={cn(
        'z-[100] flex items-center justify-center bg-background/85 backdrop-blur-sm',
        variant === 'fullscreen' ? 'fixed inset-0' : 'absolute inset-0 rounded-[inherit]',
      )}
    >
      {body}
    </motion.div>
  );
}
