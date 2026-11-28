import { setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  redirect({ href: '/app/platform/quote-requests', locale });
}
