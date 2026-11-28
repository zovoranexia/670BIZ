import { setRequestLocale } from 'next-intl/server';
import { CreditNoteDetailView } from '@/components/bo/sales/credit-note-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <CreditNoteDetailView id={id} />;
}
