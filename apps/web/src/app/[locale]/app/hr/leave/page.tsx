import { setRequestLocale } from 'next-intl/server';
import { LeaveView } from '@/components/bo/hr/leave-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <LeaveView />;
}
