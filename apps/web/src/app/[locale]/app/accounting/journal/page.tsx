import { setRequestLocale } from 'next-intl/server';
import { JournalView } from '@/components/bo/accounting/journal-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <JournalView />;
}
