import { setRequestLocale } from 'next-intl/server';
import { PortalStatementView } from '@/components/bo/portal/statement-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalStatementView />;
}
