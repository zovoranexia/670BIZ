import { setRequestLocale } from 'next-intl/server';
import { PortalQuotesView } from '@/components/bo/portal/quotes-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalQuotesView />;
}
