import { setRequestLocale } from 'next-intl/server';
import { SupplierDetailView } from '@/components/bo/purchases/supplier-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <SupplierDetailView id={id} />;
}
