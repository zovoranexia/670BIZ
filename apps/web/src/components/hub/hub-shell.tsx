'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, KeyRound, LayoutDashboard, LifeBuoy, LogOut, Menu, Server, X } from 'lucide-react';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { BrandLoader } from '@/components/brand/brand-loader';
import { hubApi } from '@/lib/hub-api';
import { useAuthActions, useSession } from '@/lib/session';
import { QueryError } from './hub-ui';
import { cn } from '@/lib/utils';

const NAV = [
  { href: '/client-hub', key: 'overview', icon: LayoutDashboard },
  { href: '/client-hub/licenses', key: 'licenses', icon: KeyRound },
  { href: '/client-hub/downloads', key: 'downloads', icon: Download },
  { href: '/client-hub/hosting', key: 'hosting', icon: Server },
  { href: '/client-hub/invoices', key: 'invoices', icon: FileText },
  { href: '/client-hub/tickets', key: 'tickets', icon: LifeBuoy },
] as const;

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations('hub.nav');
  const pathname = usePathname();
  return (
    <nav aria-label={t('overview')} className="flex flex-col gap-1">
      {NAV.map(({ href, key, icon: Icon }) => {
        const active = href === '/client-hub' ? pathname === href : pathname.startsWith(href);
        const link = (
          <Link
            key={key}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors',
              active ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground hover:bg-surface-sunken hover:text-foreground',
            )}
          >
            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
            {t(key)}
          </Link>
        );
        return onNavigate ? <SheetClose asChild key={key}>{link}</SheetClose> : link;
      })}
    </nav>
  );
}

function Splash() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <BrandLoader showLabel />
    </div>
  );
}

/** Signed-in staff accounts (the API answers 403 CLIENT_ONLY) get an explanation instead of data. */
function ClientOnly({ onSignOut }: { onSignOut: () => void }) {
  const t = useTranslations('hub');
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div role="alert" className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <h1 className="font-display text-xl font-extrabold">{t('clientOnly.title')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('clientOnly.body')}</p>
        <Button className="mt-6" variant="outline" onClick={onSignOut}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {t('signOut')}
        </Button>
      </div>
    </div>
  );
}

export function HubShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('hub');
  const tn = useTranslations('nav');
  const router = useRouter();
  const { logout } = useAuthActions();
  const [open, setOpen] = useState(false);
  const session = useSession();
  const user = session.data;
  const isClient = user?.role === 'CLIENT';
  const overview = useQuery({ queryKey: ['hub', 'overview'], queryFn: hubApi.overview, enabled: isClient });

  useEffect(() => {
    if (!session.isLoading && !session.isError && !user) router.replace('/login');
  }, [session.isLoading, session.isError, user, router]);

  const signOut = async () => {
    await logout();
    router.replace('/login');
  };

  if (session.isLoading || (!user && !session.isError)) return <Splash />;
  if (session.isError) return <div className="mx-auto max-w-md px-4 py-20"><QueryError error={session.error} onRetry={() => void session.refetch()} /></div>;
  if (!isClient) return <ClientOnly onSignOut={() => void signOut()} />;
  const company = overview.data?.contacts[0]?.name;

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-border bg-surface p-4 lg:flex">
        <Link href="/" aria-label={tn('home')} className="mb-6 flex h-10 items-center px-2">
          <Logo variant="compact" className="h-9" />
        </Link>
        <NavList />
        <div className="mt-auto rounded-xl bg-surface-sunken p-3 text-xs text-muted-foreground">
          <p className="truncate font-semibold text-foreground">{company ?? user.name}</p>
          <p>{t('title')}</p>
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-border bg-background/85 px-4 backdrop-blur sm:px-8">
          <div className="flex items-center gap-2">
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden" aria-label={tn('openMenu')}>
                  <Menu className="h-5 w-5" aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left">
                <div className="flex items-center justify-between">
                  <SheetTitle className="sr-only">{t('title')}</SheetTitle>
                  <SheetDescription className="sr-only">{t('title')}</SheetDescription>
                  <Logo variant="compact" className="h-9" />
                  <SheetClose asChild>
                    <Button variant="ghost" size="icon" aria-label={tn('closeMenu')}>
                      <X className="h-5 w-5" aria-hidden="true" />
                    </Button>
                  </SheetClose>
                </div>
                <NavList onNavigate={() => setOpen(false)} />
              </SheetContent>
            </Sheet>
            <p className="hidden text-sm text-muted-foreground sm:block">{t('welcome', { name: user.name })}</p>
          </div>
          <div className="flex items-center gap-1">
            <LanguageSwitcher />
            <ThemeToggle />
            <Button variant="ghost" size="sm" onClick={() => void signOut()} aria-label={t('signOut')}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{t('signOut')}</span>
            </Button>
          </div>
        </header>
        <main id="main" className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
