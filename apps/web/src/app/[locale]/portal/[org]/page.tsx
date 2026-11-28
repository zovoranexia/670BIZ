import { setRequestLocale } from 'next-intl/server';
import { PortalDashboardView } from '@/components/bo/portal/dashboard-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalDashboardView />;
}
