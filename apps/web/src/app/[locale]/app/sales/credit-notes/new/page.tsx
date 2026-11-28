import { setRequestLocale } from 'next-intl/server';
import { Suspense } from 'react';
import { CreditNoteForm } from '@/components/bo/sales/credit-note-form';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Suspense fallback={null}><CreditNoteForm /></Suspense>;
}
