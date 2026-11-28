import { Suspense } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { KbNewView } from '@/components/bo/support/kb-article-view';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <Suspense>
      <KbNewView />
    </Suspense>
  );
}
