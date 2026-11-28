import { setRequestLocale } from 'next-intl/server';
import { InvoiceDetailView } from '@/components/bo/sales/invoice-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <InvoiceDetailView id={id} />;
}
