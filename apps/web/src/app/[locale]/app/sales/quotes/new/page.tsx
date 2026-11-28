import { setRequestLocale } from 'next-intl/server';
import { QuoteFormNew } from '@/components/bo/sales/invoice-pages';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <QuoteFormNew />;
}
