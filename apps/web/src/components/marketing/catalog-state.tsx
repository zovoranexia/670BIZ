'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { BrandLoader } from '@/components/brand/brand-loader';

/** Shown instead of prices while the live price list loads, or when it cannot be loaded (never built-in numbers). */
export function CatalogState({ error, onRetry }: { error: boolean; onRetry: () => void }) {
  const t = useTranslations('pricing');
  if (!error) {
    return (
      <div className="flex justify-center py-16" role="status" aria-live="polite">
        <BrandLoader size={48} showLabel label={t('loading')} />
      </div>
    );
  }
  return (
    <div role="alert" className="mx-auto max-w-md py-16 text-center">
      <p className="text-muted-foreground">{t('unavailable')}</p>
      <Button className="mt-4" variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
