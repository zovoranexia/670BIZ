import { setRequestLocale } from 'next-intl/server';
import { TransactionsView } from '@/components/bo/accounting/transactions-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <TransactionsView />;
}
