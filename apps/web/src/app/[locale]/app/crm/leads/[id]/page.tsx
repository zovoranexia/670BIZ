import { setRequestLocale } from 'next-intl/server';
import { LeadDetailView } from '@/components/bo/crm/lead-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <LeadDetailView id={id} />;
}
