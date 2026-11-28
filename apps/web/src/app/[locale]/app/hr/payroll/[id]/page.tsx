import { setRequestLocale } from 'next-intl/server';
import { PayrollRunView } from '@/components/bo/hr/payroll-run-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <PayrollRunView id={id} />;
}
