import { setRequestLocale } from 'next-intl/server';
import { RecurringView } from '@/components/bo/sales/recurring-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <RecurringView />;
}
