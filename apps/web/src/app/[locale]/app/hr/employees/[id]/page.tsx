import { setRequestLocale } from 'next-intl/server';
import { EmployeeDetailView } from '@/components/bo/hr/employee-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <EmployeeDetailView id={id} />;
}
