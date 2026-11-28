import { setRequestLocale } from 'next-intl/server';
import { OrdersView } from '@/components/bo/purchases/orders-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <OrdersView />;
}
