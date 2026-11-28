import { setRequestLocale } from 'next-intl/server';
import { LeadsView } from '@/components/bo/crm/leads-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <LeadsView />;
}
