import { setRequestLocale } from 'next-intl/server';
import { CampaignDetailView } from '@/components/bo/crm/campaign-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <CampaignDetailView id={id} />;
}
