import { setRequestLocale } from 'next-intl/server';
import { Suspense } from 'react';
import { TicketsView } from '@/components/bo/support/tickets-view';
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Suspense>
      <TicketsView />
    </Suspense>;
}
