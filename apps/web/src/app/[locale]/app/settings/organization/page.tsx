import { setRequestLocale } from 'next-intl/server';
import { OrganizationView } from '@/components/bo/settings/org-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <OrganizationView />;
}
