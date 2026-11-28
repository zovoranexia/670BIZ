import { setRequestLocale } from 'next-intl/server';
import { CalendarView } from '@/components/bo/work/calendar-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <CalendarView />;
}
