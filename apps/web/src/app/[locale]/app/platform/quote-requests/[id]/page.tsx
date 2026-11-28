import { setRequestLocale } from 'next-intl/server';
import { QuoteRequestDetailView } from '@/components/bo/platform/quotes-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <QuoteRequestDetailView id={id} />;
}
