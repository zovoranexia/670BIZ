import { setRequestLocale } from 'next-intl/server';
import { CampaignsView } from '@/components/bo/crm/campaigns-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <CampaignsView />;
}
