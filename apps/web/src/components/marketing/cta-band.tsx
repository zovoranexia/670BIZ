import { useTranslations } from 'next-intl';
import { ArrowRight } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';

export function CtaBand() {
  const t = useTranslations('cta');
  return (
    <section className="pb-24">
      <div className="container">
        <div className="relative overflow-hidden rounded-3xl bg-brand-primary px-6 py-14 text-center text-brand-primary-fg shadow-lg dark:bg-surface-raised dark:text-foreground sm:px-12">
          <div aria-hidden="true" className="absolute -right-16 -top-16 h-64 w-64 rounded-full bg-brand-accent/30 blur-3xl" />
          <h2 className="relative mx-auto max-w-2xl font-display text-3xl font-extrabold sm:text-4xl">{t('title')}</h2>
          <p className="relative mx-auto mt-4 max-w-xl opacity-85">{t('body')}</p>
          <div className="relative mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild size="lg" variant="accent">
              <Link href="/#pricing">
                {t('primary')} <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="border-white/30 bg-transparent text-inherit hover:bg-white/10">
              <Link href="/#estimator">{t('secondary')}</Link>
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
