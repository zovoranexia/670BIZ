import { setRequestLocale } from 'next-intl/server';
import { TimesheetsView } from '@/components/bo/work/timesheets-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <TimesheetsView />;
}
