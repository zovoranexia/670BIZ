import { setRequestLocale } from 'next-intl/server';
import { HostingDetailView } from '@/components/bo/platform/hosting-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <HostingDetailView id={id} />;
}
