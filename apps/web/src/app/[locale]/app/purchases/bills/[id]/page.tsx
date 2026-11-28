import { setRequestLocale } from 'next-intl/server';
import { BillDetailView } from '@/components/bo/purchases/bill-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <BillDetailView id={id} />;
}
