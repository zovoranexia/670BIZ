import { setRequestLocale } from 'next-intl/server';
import { ContactDetailView } from '@/components/bo/crm/contact-detail-view';

export default async function Page({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return <ContactDetailView id={id} />;
}
