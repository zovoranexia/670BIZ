import { setRequestLocale } from 'next-intl/server';
import { PortalTicketDetailView } from '@/components/bo/portal/ticket-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <PortalTicketDetailView id={id} />;
}
