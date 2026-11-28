import { setRequestLocale } from 'next-intl/server';
import { OverviewView } from '@/components/hub/overview-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <OverviewView />;
}
