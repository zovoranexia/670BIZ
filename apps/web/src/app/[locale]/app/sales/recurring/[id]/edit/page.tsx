import { setRequestLocale } from 'next-intl/server';
import { RecurringForm } from '@/components/bo/sales/recurring-form';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <RecurringForm id={id} />;
}
