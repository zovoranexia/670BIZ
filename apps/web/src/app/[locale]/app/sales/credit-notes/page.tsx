import { setRequestLocale } from 'next-intl/server';
import { CreditNotesView } from '@/components/bo/sales/credit-notes-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <CreditNotesView />;
}
