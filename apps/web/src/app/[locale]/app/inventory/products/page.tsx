import { setRequestLocale } from 'next-intl/server';
import { ProductsView } from '@/components/bo/inventory/products-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ProductsView />;
}
