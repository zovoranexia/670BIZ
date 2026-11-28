import { setRequestLocale } from 'next-intl/server';
import { PayrollView } from '@/components/bo/hr/payroll-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PayrollView />;
}
