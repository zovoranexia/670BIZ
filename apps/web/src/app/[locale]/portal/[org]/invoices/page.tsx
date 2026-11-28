import { setRequestLocale } from 'next-intl/server';
import { PortalInvoicesView } from '@/components/bo/portal/invoices-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalInvoicesView />;
}
