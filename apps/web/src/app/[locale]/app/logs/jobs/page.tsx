import { setRequestLocale } from 'next-intl/server';
import { JobLogView } from '@/components/bo/logs/jobs-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <JobLogView />;
}
