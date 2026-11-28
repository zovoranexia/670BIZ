import { setRequestLocale } from 'next-intl/server';
import { JournalEntryView } from '@/components/bo/accounting/journal-entry-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <JournalEntryView id={id} />;
}
