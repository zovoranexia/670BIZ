import { setRequestLocale } from 'next-intl/server';
import { TaxesView } from '@/components/bo/settings/taxes-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <TaxesView />;
}
