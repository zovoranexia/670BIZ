import { setRequestLocale } from 'next-intl/server';
import { FixedAssetsView } from '@/components/bo/accounting/fixed-assets-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <FixedAssetsView />;
}
