import { setRequestLocale } from 'next-intl/server';
import { HostingView } from '@/components/bo/platform/hosting-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <HostingView />;
}
