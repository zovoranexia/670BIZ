import { setRequestLocale } from 'next-intl/server';
import { ModulesView } from '@/components/bo/settings/modules-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ModulesView />;
}
