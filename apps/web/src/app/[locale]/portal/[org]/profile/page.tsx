import { setRequestLocale } from 'next-intl/server';
import { PortalProfileView } from '@/components/bo/portal/profile-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalProfileView />;
}
