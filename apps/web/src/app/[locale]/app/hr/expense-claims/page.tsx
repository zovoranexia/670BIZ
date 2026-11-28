import { setRequestLocale } from 'next-intl/server';
import { ExpenseClaimsView } from '@/components/bo/hr/expense-claims-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ExpenseClaimsView />;
}
