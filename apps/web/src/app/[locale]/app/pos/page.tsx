import { setRequestLocale } from 'next-intl/server';
import { PosView } from '@/components/bo/pos/pos-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PosView />;
}
