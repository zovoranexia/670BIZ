'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Menu, X } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { LanguageSwitcher } from './language-switcher';
import { ThemeToggle } from './theme-toggle';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { TryDemoButton } from '@/components/marketing/try-demo-button';

const LINKS = [
  { href: '/#modules', key: 'modules' },
  { href: '/#pricing', key: 'pricing' },
  { href: '/#estimator', key: 'estimator' },
  { href: '/#faq', key: 'faq' },
] as const;

export function Navbar() {
  const t = useTranslations('nav');
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={cn(
        'sticky top-0 z-40 w-full transition-all duration-300',
        scrolled ? 'border-b border-border bg-background/95 shadow-sm backdrop-blur-xl' : 'border-b border-transparent bg-transparent',
      )}
    >
      <div className="container flex h-16 items-center justify-between gap-4">
        <Link href="/" aria-label={t('home')} className="h-9 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Logo variant="compact" className="h-full" />
        </Link>

        <nav aria-label={t('main')} className="hidden items-center gap-1 lg:flex">
          {LINKS.map((l) => (
            <Link
              key={l.key}
              href={l.href}
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-sunken hover:text-foreground"
            >
              {t(l.key)}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <LanguageSwitcher />
          <ThemeToggle />
          <div className="ml-2 hidden items-center gap-2 lg:flex">
            <TryDemoButton />
            <Button asChild variant="ghost" size="sm">
              <Link href="/login">{t('login')}</Link>
            </Button>
            <Button asChild variant="accent" size="sm">
              <Link href="/client-hub">{t('clientHub')}</Link>
            </Button>
          </div>

          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t('openMenu')}>
                <Menu className="h-5 w-5" aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent>
              <div className="flex items-center justify-between">
                <SheetTitle className="sr-only">{t('main')}</SheetTitle>
                <SheetDescription className="sr-only">{t('main')}</SheetDescription>
                <Logo variant="compact" className="h-9" />
                <SheetClose asChild>
                  <Button variant="ghost" size="icon" aria-label={t('closeMenu')}>
                    <X className="h-5 w-5" aria-hidden="true" />
                  </Button>
                </SheetClose>
              </div>
              <nav aria-label={t('main')} className="mt-4 flex flex-col gap-1">
                {LINKS.map((l) => (
                  <SheetClose asChild key={l.key}>
                    <Link href={l.href} className="rounded-lg px-3 py-3 text-base font-semibold hover:bg-surface-sunken">
                      {t(l.key)}
                    </Link>
                  </SheetClose>
                ))}
              </nav>
              <div className="mt-auto flex flex-col gap-2">
                <TryDemoButton size="md" onStarted={() => setOpen(false)} />
                <SheetClose asChild>
                  <Button asChild variant="outline">
                    <Link href="/login">{t('login')}</Link>
                  </Button>
                </SheetClose>
                <SheetClose asChild>
                  <Button asChild variant="accent">
                    <Link href="/client-hub">{t('clientHub')}</Link>
                  </Button>
                </SheetClose>
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
