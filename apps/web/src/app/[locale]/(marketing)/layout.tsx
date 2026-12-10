import { getTranslations, setRequestLocale } from 'next-intl/server';
import { BackToTop } from '@/components/layout/back-to-top';
import { Footer } from '@/components/layout/footer';
import { Navbar } from '@/components/layout/navbar';
import { DemoAutoStart } from '@/components/marketing/try-demo-button';

export default async function MarketingLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  // Layouts render in parallel with the root layout: each must set the locale itself.
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('common');
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[200] focus:rounded-lg focus:bg-brand-primary focus:px-4 focus:py-2 focus:text-brand-primary-fg"
      >
        {t('skipToContent')}
      </a>
      <Navbar />
      <main id="main">{children}</main>
      <Footer />
      <BackToTop />
      <DemoAutoStart />
    </>
  );
}
