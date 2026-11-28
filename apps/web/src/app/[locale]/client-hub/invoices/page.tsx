import { setRequestLocale } from 'next-intl/server';
import { InvoicesView } from '@/components/hub/invoices-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <InvoicesView />;
}
