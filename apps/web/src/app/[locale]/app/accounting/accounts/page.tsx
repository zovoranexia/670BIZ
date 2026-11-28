import { setRequestLocale } from 'next-intl/server';
import { AccountsView } from '@/components/bo/accounting/accounts-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <AccountsView />;
}
