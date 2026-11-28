import { setRequestLocale } from 'next-intl/server';
import { BankAccountView } from '@/components/bo/accounting/bank-accounts-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <BankAccountView id={id} />;
}
