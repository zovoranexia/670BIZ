import { setRequestLocale } from 'next-intl/server';
import { KbView } from '@/components/bo/support/kb-view';
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <KbView />;
}
