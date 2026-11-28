import { setRequestLocale } from 'next-intl/server';
import { SlaView } from '@/components/bo/support/sla-view';
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <SlaView />;
}
