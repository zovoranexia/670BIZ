import { setRequestLocale } from 'next-intl/server';
import { LicenseDetailView } from '@/components/bo/platform/licenses-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <LicenseDetailView id={id} />;
}
