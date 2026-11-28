'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { FileText, LayoutDashboard, LifeBuoy, LogOut, Menu, ReceiptText, ScrollText, UserRound, X } from 'lucide-react';
import { ConfirmProvider } from '@/components/bo/confirm';
import { ErrorState } from '@/components/bo/states';
import { ToastProvider } from '@/components/bo/toast';
import { BrandLoader } from '@/components/brand/brand-loader';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { ApiError } from '@/lib/http';
import { useAuthActions, useSession, type SessionUser } from '@/lib/session';
import { cn } from '@/lib/utils';
import { brandCss } from './brand';
import { PortalLogin } from './portal-login';
import { fetchBranding, portalPath, usePortalSlug, type PortalBranding } from './portal-api';

const NAV = [
  { sub: '', key: 'dashboard', icon: LayoutDashboard },
  { sub: '/invoices', key: 'invoices', icon: FileText },
  { sub: '/quotes', key: 'quotes', icon: ReceiptText },
  { sub: '/statement', key: 'statement', icon: ScrollText },
  { sub: '/tickets', key: 'support', icon: LifeBuoy },
  { sub: '/profile', key: 'profile', icon: UserRound },
] as const;

/** The signed-in user belongs to THIS organization (the portal login is organization specific). */
function belongsTo(user: SessionUser, slug: string): boolean {
  const org = user.organizations.find((o) => o.slug === slug);
  return !!org && org.id === user.organizationId;
}

function Splash({ label }: { label?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background" role="status" aria-live="polite">
      <BrandLoader showLabel label={label} />
    </div>
  );
}

function BrandMark({ branding, slug }: { branding: PortalBranding; slug: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <Link href={portalPath(slug)} className="flex min-w-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {branding.logoUrl && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element -- organization-supplied remote logo, any host
        <img src={branding.logoUrl} alt={branding.name} onError={() => setBroken(true)} className="h-9 max-w-[10rem] object-contain" />
      ) : (
        <span className="truncate font-display text-lg font-extrabold text-brand-primary">{branding.name}</span>
      )}
    </Link>
  );
}

function NavLinks({ slug, onNavigate, orientation }: { slug: string; onNavigate?: () => void; orientation: 'row' | 'column' }) {
  const t = useTranslations('bo.portal.nav');
  const pathname = usePathname();
  return (
    <nav aria-label={t('label')} className={cn('flex gap-1', orientation === 'column' ? 'flex-col' : 'items-center')}>
      {NAV.map(({ sub, key, icon: Icon }) => {
        const href = portalPath(slug, sub);
        const active = sub === '' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        const link = (
          <Link
            key={key}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground hover:bg-surface-sunken hover:text-foreground',
            )}
          >
            <Icon className={cn('h-4 w-4', orientation === 'row' && 'hidden xl:block')} aria-hidden="true" />
            {t(key)}
          </Link>
        );
        return onNavigate ? (
          <SheetClose asChild key={key}>
            {link}
          </SheetClose>
        ) : (
          link
        );
      })}
    </nav>
  );
}

/** Branded page frame: scoped colour tokens, header, footer. `authed` adds navigation and the sign-out button. */
function Frame({ branding, slug, authed, onSignOut, children }: { branding: PortalBranding; slug: string; authed: boolean; onSignOut?: () => void; children: React.ReactNode }) {
  const t = useTranslations('bo.portal');
  const [open, setOpen] = useState(false);
  const css = brandCss(branding.brandPrimaryHex, branding.brandAccentHex);

  useEffect(() => {
    document.title = branding.name;
  }, [branding.name]);

  return (
    <div className="portal-root flex min-h-screen flex-col bg-background text-foreground">
      {/* Values are derived from validated #RRGGBB digits only (see brand.ts). */}
      {css ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null}
      <a href="#portal-main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:shadow-lg">
        {t('nav.skip')}
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur print:hidden">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {authed ? (
              <Sheet open={open} onOpenChange={setOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t('nav.openMenu')}>
                    <Menu className="h-5 w-5" aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="left">
                  <div className="flex items-center justify-between gap-2">
                    <SheetTitle className="truncate font-display text-lg font-bold">{branding.name}</SheetTitle>
                    <SheetDescription className="sr-only">{t('nav.label')}</SheetDescription>
                    <SheetClose asChild>
                      <Button variant="ghost" size="icon" aria-label={t('nav.closeMenu')}>
                        <X className="h-5 w-5" aria-hidden="true" />
                      </Button>
                    </SheetClose>
                  </div>
                  <NavLinks slug={slug} orientation="column" onNavigate={() => setOpen(false)} />
                </SheetContent>
              </Sheet>
            ) : null}
            <BrandMark branding={branding} slug={slug} />
          </div>
          {authed ? (
            <div className="hidden lg:block">
              <NavLinks slug={slug} orientation="row" />
            </div>
          ) : null}
          <div className="flex items-center gap-1">
            <LanguageSwitcher />
            <ThemeToggle />
            {onSignOut ? (
              <Button variant="ghost" size="sm" onClick={onSignOut} aria-label={t('shell.signOut')}>
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{t('shell.signOut')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </header>
      <main id="portal-main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus-visible:outline-none sm:px-6">
        {children}
      </main>
      <footer className="border-t border-border py-5 text-center text-xs text-muted-foreground print:hidden">
        <p>{t('shell.poweredBy')}</p>
      </footer>
    </div>
  );
}

function Unavailable({ onRetry }: { onRetry?: () => void }) {
  const t = useTranslations('bo.portal.shell');
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4">
      <div className="absolute right-4 top-4 flex gap-1">
        <LanguageSwitcher />
        <ThemeToggle />
      </div>
      <div role="alert" className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <h1 className="font-display text-xl font-extrabold">{t('unavailableTitle')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('unavailableBody')}</p>
        {onRetry ? (
          <Button className="mt-5" variant="outline" size="sm" onClick={onRetry}>
            {t('retry')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function StaffBlock({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const t = useTranslations('bo.portal.shell');
  return (
    <div className="mx-auto max-w-md pt-10">
      <div role="alert" className="rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <h1 className="font-display text-xl font-extrabold">{t('staffTitle')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('staffBody')}</p>
        <p className="mt-3 text-xs text-muted-foreground">{t('signedInAs', { name: user.name })}</p>
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          <Button asChild>
            <Link href="/app">{t('goBackoffice')}</Link>
          </Button>
          <Button variant="outline" onClick={onSignOut}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {t('signOut')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const slug = usePortalSlug();
  const router = useRouter();
  const pathname = usePathname();
  const { logout } = useAuthActions();
  const branding = useQuery({
    queryKey: ['portal', slug, 'branding'],
    queryFn: () => fetchBranding(slug),
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 1,
    staleTime: 5 * 60_000,
  });
  const session = useSession();
  const user = session.data;
  const clientOk = !!user && user.role === 'CLIENT' && belongsTo(user, slug);
  const onLoginRoute = pathname === portalPath(slug, '/login');

  useEffect(() => {
    if (clientOk && onLoginRoute) router.replace(portalPath(slug));
  }, [clientOk, onLoginRoute, router, slug]);

  const signOut = () => void logout();

  if (branding.isLoading) return <Splash />;
  if (branding.error) {
    return branding.error instanceof ApiError && branding.error.status === 404 ? (
      <Unavailable />
    ) : (
      <div className="mx-auto max-w-md px-4 py-20">
        <ErrorState error={branding.error} onRetry={() => void branding.refetch()} />
      </div>
    );
  }
  if (!branding.data) return <Splash />;
  if (session.isLoading) return <Splash />;
  if (session.isError) {
    return (
      <div className="mx-auto max-w-md px-4 py-20">
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      </div>
    );
  }
  if (user && user.role !== 'CLIENT') {
    return (
      <Frame branding={branding.data} slug={slug} authed={false} onSignOut={signOut}>
        <StaffBlock user={user} onSignOut={signOut} />
      </Frame>
    );
  }
  if (!clientOk) {
    return (
      <Frame branding={branding.data} slug={slug} authed={false}>
        <PortalLogin branding={branding.data} slug={slug} />
      </Frame>
    );
  }
  return (
    <Frame branding={branding.data} slug={slug} authed onSignOut={signOut}>
      {onLoginRoute ? <Splash /> : children}
    </Frame>
  );
}

/** Layout client component of /portal/[org]/*: providers + branding + sign-in / customer / staff gating. */
export function PortalShell({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <Gate>{children}</Gate>
      </ConfirmProvider>
    </ToastProvider>
  );
}
