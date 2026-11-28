import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { PortalShell } from '@/components/bo/portal/portal-shell';

export const metadata: Metadata = { title: { default: 'Customer portal', template: '%s' }, robots: { index: false, follow: false } };

/** White-label customer portal. Deliberately outside the backoffice shell and the marketing layouts. */
export default async function PortalLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string; org: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <PortalShell>{children}</PortalShell>;
}
