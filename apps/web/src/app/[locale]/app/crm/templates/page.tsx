import { setRequestLocale } from 'next-intl/server';
import { TemplatesView } from '@/components/bo/crm/templates-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <TemplatesView />;
}
