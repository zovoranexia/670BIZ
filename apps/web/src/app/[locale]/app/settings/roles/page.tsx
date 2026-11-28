import { setRequestLocale } from 'next-intl/server';
import { RolesView } from '@/components/bo/settings/roles-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <RolesView />;
}
