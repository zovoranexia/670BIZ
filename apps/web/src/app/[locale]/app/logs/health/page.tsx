import { setRequestLocale } from 'next-intl/server';
import { SystemHealthView } from '@/components/bo/logs/health-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <SystemHealthView />;
}
