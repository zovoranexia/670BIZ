import { setRequestLocale } from 'next-intl/server';
import { ContractsView } from '@/components/bo/work/contracts-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ContractsView />;
}
