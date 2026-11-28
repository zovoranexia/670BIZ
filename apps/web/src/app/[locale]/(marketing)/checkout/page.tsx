import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { BillingInterval } from '@670biz/shared';
import { CheckoutForm } from '@/components/marketing/checkout-form';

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
  return <CheckoutForm planKey={plan} interval={parsed} />;
}
