import { setRequestLocale } from 'next-intl/server';
import { PaymentsView } from '@/components/bo/sales/payments-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PaymentsView />;
}
