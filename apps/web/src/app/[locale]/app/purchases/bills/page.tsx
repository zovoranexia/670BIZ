import { setRequestLocale } from 'next-intl/server';
import { BillsView } from '@/components/bo/purchases/bills-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <BillsView />;
}
