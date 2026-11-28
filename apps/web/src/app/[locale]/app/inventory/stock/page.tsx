import { setRequestLocale } from 'next-intl/server';
import { StockView } from '@/components/bo/inventory/stock-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <StockView />;
}
