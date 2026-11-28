import { useTranslations } from 'next-intl';

export function TrustStrip() {
  const t = useTranslations('trust');
  const items = [1, 2, 3, 4] as const;
  return (
    <section aria-label="670Biz" className="border-y border-border bg-surface">
      <dl className="container grid grid-cols-2 gap-y-8 py-10 lg:grid-cols-4">
        {items.map((i) => (
          <div key={i} className="text-center">
            <dt className="order-2 mt-1 text-sm text-muted-foreground">{t(`item${i}Label`)}</dt>
            <dd className="font-display text-3xl font-extrabold text-brand-primary sm:text-4xl">{t(`item${i}Value`)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
