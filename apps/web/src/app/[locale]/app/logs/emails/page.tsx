import { setRequestLocale } from 'next-intl/server';
import { EmailLogView } from '@/components/bo/logs/emails-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <EmailLogView />;
}
