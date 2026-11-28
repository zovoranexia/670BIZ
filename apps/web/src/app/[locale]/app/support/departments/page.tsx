import { setRequestLocale } from 'next-intl/server';
import { DepartmentsView } from '@/components/bo/support/departments-view';
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <DepartmentsView />;
}
