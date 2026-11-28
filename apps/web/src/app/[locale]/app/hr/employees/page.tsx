import { setRequestLocale } from 'next-intl/server';
import { EmployeesView } from '@/components/bo/hr/employees-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <EmployeesView />;
}
