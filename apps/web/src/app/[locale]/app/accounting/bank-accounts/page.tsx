import { setRequestLocale } from 'next-intl/server';
import { BankAccountsView } from '@/components/bo/accounting/bank-accounts-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <BankAccountsView />;
}
