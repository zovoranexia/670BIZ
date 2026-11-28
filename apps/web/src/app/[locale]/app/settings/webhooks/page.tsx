import { setRequestLocale } from 'next-intl/server';
import { WebhooksView } from '@/components/bo/settings/webhooks-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <WebhooksView />;
}
