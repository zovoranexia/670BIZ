import { setRequestLocale } from 'next-intl/server';
import { ReleaseDetailView } from '@/components/bo/platform/releases-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <ReleaseDetailView id={id} />;
}
