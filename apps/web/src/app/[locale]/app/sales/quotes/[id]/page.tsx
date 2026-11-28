import { setRequestLocale } from 'next-intl/server';
import { QuoteDetailView } from '@/components/bo/sales/quote-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <QuoteDetailView id={id} />;
}
