'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Eye } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';

/** Shown across the backoffice while signed in to the public demo: it is read-only and the data is sample data. */
export function DemoBanner({ onExit }: { onExit: () => Promise<void> }) {
  const t = useTranslations('demo');
  const locale = useLocale();
  // After signing out, go to the website home (a full navigation: the backoffice shell would otherwise redirect to /login first).
  const exit = () => void onExit().then(() => window.location.assign(locale === 'en' ? '/' : `/${locale}`));
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b border-info/30 bg-info-soft px-4 py-2 text-sm">
      <p className="flex items-center gap-2">
        <Eye className="h-4 w-4 shrink-0 text-info" aria-hidden="true" />
        <span>
          <strong className="font-semibold">{t('bannerTitle')}</strong> {t('bannerBody')}
        </span>
      </p>
      <div className="flex items-center gap-2">
        <Button asChild size="sm" variant="accent" className="h-8">
          <Link href="/#estimator">{t('requestQuote')}</Link>
        </Button>
        <Button asChild size="sm" variant="outline" className="h-8">
          <Link href="/#pricing">{t('seePricing')}</Link>
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={exit}>
          {t('exit')}
        </Button>
      </div>
    </div>
  );
}
