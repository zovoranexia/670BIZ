import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { BillingInterval } from '@670biz/shared';
import { CheckoutForm } from '@/components/marketing/checkout-form';
import { Link } from '@/i18n/navigation';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return { title: t('checkoutTitle'), robots: { index: false } };
}

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ plan?: string; interval?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { plan = '', interval } = await searchParams;
  const parsed: BillingInterval = interval === 'MONTHLY' ? 'MONTHLY' : 'ANNUAL';
  const t = await getTranslations({ locale, namespace: 'legal' });
  return (
    <>
      <CheckoutForm planKey={plan} interval={parsed} />
      <p className="container pb-12 text-center text-sm text-muted-foreground">
        {t.rich('checkoutNote', {
          terms: (chunks) => <Link href="/terms" className="font-semibold text-brand-primary underline-offset-4 hover:underline">{chunks}</Link>,
          privacy: (chunks) => <Link href="/privacy" className="font-semibold text-brand-primary underline-offset-4 hover:underline">{chunks}</Link>,
        })}
      </p>
    </>
  );
}
