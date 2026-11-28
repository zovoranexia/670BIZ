import { setRequestLocale } from 'next-intl/server';
import { WarehousesView } from '@/components/bo/inventory/warehouses-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <WarehousesView />;
}
