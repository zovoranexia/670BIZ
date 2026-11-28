import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { BackofficeShell } from '@/components/bo/shell';

export const metadata: Metadata = { title: { default: '670Biz', template: '%s | 670Biz' }, robots: { index: false, follow: false } };

export default async function BackofficeLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <BackofficeShell>{children}</BackofficeShell>;
}
