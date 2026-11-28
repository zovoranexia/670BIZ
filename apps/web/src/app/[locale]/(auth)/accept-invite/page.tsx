import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { AcceptInviteForm } from '@/components/marketing/auth-link-forms';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth' });
  return { title: t('inviteTitle'), robots: { index: false }, referrer: 'no-referrer' };
}

export default async function AcceptInvitePage({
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
      <h1 className="font-display text-3xl font-extrabold">{t('inviteTitle')}</h1>
      <p className="mb-8 mt-2 text-muted-foreground">{t('inviteSubtitle')}</p>
      <AcceptInviteForm token={typeof token === 'string' ? token : ''} />
    </>
  );
}
