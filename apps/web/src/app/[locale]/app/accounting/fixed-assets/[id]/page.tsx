import { setRequestLocale } from 'next-intl/server';
import { FixedAssetView } from '@/components/bo/accounting/fixed-asset-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <FixedAssetView id={id} />;
}
