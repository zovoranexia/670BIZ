import { setRequestLocale } from 'next-intl/server';
import { RecurringDetailView } from '@/components/bo/sales/recurring-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <RecurringDetailView id={id} />;
}
