import { setRequestLocale } from 'next-intl/server';
import { PricingView } from '@/components/bo/platform/pricing-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PricingView />;
}
