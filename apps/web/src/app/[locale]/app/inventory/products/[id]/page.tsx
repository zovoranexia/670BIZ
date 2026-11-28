import { setRequestLocale } from 'next-intl/server';
import { ProductDetailView } from '@/components/bo/inventory/product-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <ProductDetailView id={id} />;
}
