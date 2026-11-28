import { cn } from '@/lib/utils';

type LogoProps = {
  /** full = icon + wordmark + tagline, compact = icon + wordmark, icon = tile only. */
  variant?: 'full' | 'compact' | 'icon';
  className?: string;
  alt?: string;
};

const FILES = {
  full: ['logo.svg', 'logo-reversed.svg'],
  compact: ['logo-compact.svg', 'logo-compact-reversed.svg'],
  icon: ['logo-icon.svg', 'logo-icon-reversed.svg'],
} as const;

/** Swaps between the official light and reversed logo files with the active theme. */
export function Logo({ variant = 'compact', className, alt = '670Biz' }: LogoProps) {
  const [light, dark] = FILES[variant];
  return (
    <span className={cn('inline-flex shrink-0', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/brand/${light}`} alt={alt} className="h-full w-auto dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/brand/${dark}`} alt="" aria-hidden="true" className="hidden h-full w-auto dark:block" />
    </span>
  );
}
