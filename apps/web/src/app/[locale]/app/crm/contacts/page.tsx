import { setRequestLocale } from 'next-intl/server';
import { ContactsView } from '@/components/bo/crm/contacts-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <ContactsView />;
}
