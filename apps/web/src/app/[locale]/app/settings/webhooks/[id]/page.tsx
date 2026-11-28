import { setRequestLocale } from 'next-intl/server';
import { WebhookDetailView } from '@/components/bo/settings/webhooks-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <WebhookDetailView id={id} />;
}
