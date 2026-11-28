import { setRequestLocale } from 'next-intl/server';
import { TicketDetailView } from '@/components/bo/support/ticket-detail-view';
export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <TicketDetailView id={id} />;
}
