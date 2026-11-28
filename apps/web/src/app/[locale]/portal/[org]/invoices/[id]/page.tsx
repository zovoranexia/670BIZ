import { setRequestLocale } from 'next-intl/server';
import { PortalInvoiceDetailView } from '@/components/bo/portal/invoice-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; org: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <PortalInvoiceDetailView id={id} />;
}
