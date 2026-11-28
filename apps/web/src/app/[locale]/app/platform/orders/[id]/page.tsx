import { setRequestLocale } from 'next-intl/server';
import { OrderDetailView } from '@/components/bo/platform/orders-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <OrderDetailView id={id} />;
}
