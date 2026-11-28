import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ResetPasswordForm } from '@/components/marketing/auth-link-forms';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth' });
  // The token is in the URL: keep the page out of search indexes and never send it as a referrer.
  return { title: t('resetTitle'), robots: { index: false }, referrer: 'no-referrer' };
}

export default async function ResetPasswordPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { token } = await searchParams;
  const t = await getTranslations('auth');
  return (
    <>
      <h1 className="font-display text-3xl font-extrabold">{t('resetTitle')}</h1>
      <p className="mb-8 mt-2 text-muted-foreground">{t('resetSubtitle')}</p>
      <ResetPasswordForm token={typeof token === 'string' ? token : ''} />
    </>
  );
}
