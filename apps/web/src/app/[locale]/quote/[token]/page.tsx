import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { Logo } from '@/components/brand/logo';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { QuoteView } from '@/components/pay/quote-view';

export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };

/**
 * Public quote page (no login), linked from the quote e-mail. The token in the URL is a 256-bit secret,
 * so the page is never indexed and sends no Referer (it must not leak to third parties).
 */
export default async function QuotePage({ params }: { params: Promise<{ locale: string; token: string }> }) {
  const { locale, token } = await params;
  setRequestLocale(locale);
  return (
    <div className="min-h-screen bg-surface-sunken/60">
      <header className="container flex h-16 items-center justify-between">
        <Logo variant="compact" className="h-9" />
        <div className="flex items-center gap-1"><LanguageSwitcher /><ThemeToggle /></div>
      </header>
      <main className="container max-w-2xl py-8">
        <QuoteView token={token} />
      </main>
    </div>
  );
}
