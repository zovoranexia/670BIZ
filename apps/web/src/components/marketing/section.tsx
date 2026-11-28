import { cn } from '@/lib/utils';

export function SectionHeader({
  id,
  eyebrow,
  title,
  subtitle,
  align = 'center',
  className,
}: {
  id?: string;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  align?: 'center' | 'left';
  className?: string;
}) {
  return (
    <div className={cn('max-w-2xl', align === 'center' && 'mx-auto text-center', className)}>
      {eyebrow ? <p className="text-sm font-bold uppercase tracking-widest text-brand-accent-strong">{eyebrow}</p> : null}
      <h2 id={id} className="mt-3 font-display text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">{title}</h2>
      {subtitle ? <p className="mt-4 text-base leading-relaxed text-muted-foreground sm:text-lg">{subtitle}</p> : null}
    </div>
  );
}

export function Section({
  id,
  className,
  children,
  'aria-labelledby': labelledBy,
}: {
  id?: string;
  className?: string;
  children: React.ReactNode;
  'aria-labelledby'?: string;
}) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={cn('scroll-mt-20 py-20 sm:py-24', className)}>
      <div className="container">{children}</div>
    </section>
  );
}
