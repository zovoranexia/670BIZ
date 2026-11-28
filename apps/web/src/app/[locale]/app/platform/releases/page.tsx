import { setRequestLocale } from 'next-intl/server';
import { ReleasesView } from '@/components/bo/platform/releases-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ReleasesView />;
}
