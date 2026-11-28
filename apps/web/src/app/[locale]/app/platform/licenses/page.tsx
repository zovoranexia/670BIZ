import { setRequestLocale } from 'next-intl/server';
import { LicensesView } from '@/components/bo/platform/licenses-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <LicensesView />;
}
