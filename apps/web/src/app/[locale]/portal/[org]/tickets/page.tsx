import { setRequestLocale } from 'next-intl/server';
import { PortalTicketsView } from '@/components/bo/portal/tickets-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalTicketsView />;
}
