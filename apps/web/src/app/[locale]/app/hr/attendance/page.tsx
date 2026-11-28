import { setRequestLocale } from 'next-intl/server';
import { AttendanceView } from '@/components/bo/hr/attendance-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <AttendanceView />;
}
