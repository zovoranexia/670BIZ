import { setRequestLocale } from 'next-intl/server';
import { PoliciesView } from '@/components/bo/hr/policies-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PoliciesView />;
}
