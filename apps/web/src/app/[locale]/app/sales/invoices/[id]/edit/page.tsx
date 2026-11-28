import { setRequestLocale } from 'next-intl/server';
import { InvoiceForm } from '@/components/bo/sales/invoice-form';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <InvoiceForm id={id} />;
}
