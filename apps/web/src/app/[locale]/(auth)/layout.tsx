import { setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { Logo } from '@/components/brand/logo';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';

export default async function AuthLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-center justify-between">
          <Link href="/" aria-label="670Biz" className="h-9">
            <Logo variant="compact" className="h-full" />
          </Link>
          <div className="flex items-center gap-1">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </div>
        <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">{children}</main>
      </div>
      <aside aria-hidden="true" className="relative hidden overflow-hidden bg-brand-primary lg:block dark:bg-surface-raised">
        <div className="absolute -left-20 top-1/4 h-96 w-96 rounded-full bg-brand-accent/30 blur-[110px]" />
        <div className="absolute -right-24 bottom-10 h-80 w-80 rounded-full bg-white/10 blur-[90px]" />
        <div className="relative flex h-full items-center justify-center p-12">
          <Logo variant="icon" className="h-56 drop-shadow-2xl" />
        </div>
      </aside>
    </div>
  );
}
