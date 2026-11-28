import { setRequestLocale } from 'next-intl/server';
import { PortalQuoteDetailView } from '@/components/bo/portal/quote-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <PortalQuoteDetailView id={id} />;
}
