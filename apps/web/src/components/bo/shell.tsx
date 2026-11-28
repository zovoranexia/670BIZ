'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Building2, Check, ChevronsUpDown, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search, ShieldAlert, ToggleLeft, X } from 'lucide-react';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { Logo } from '@/components/brand/logo';
import { BrandLoader } from '@/components/brand/brand-loader';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { useAuthActions, useSession, type SessionUser } from '@/lib/session';
import { cn } from '@/lib/utils';
import { can, moduleDisabled, navItemForPath, useVisibleNav } from './access';
import { CommandPalette } from './command-palette';
import { DemoBanner } from './demo-banner';
import { ToastProvider, useToast } from './toast';
import { ConfirmProvider } from './confirm';
import { ErrorState, useErrorMessage } from './states';

const COLLAPSE_KEY = 'bo.sidebar.collapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function NavList({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const t = useTranslations('bo.common.nav');
  const pathname = usePathname();
  const groups = useVisibleNav();
  const activeKey = navItemForPath(pathname)?.key;

  return (
    <nav aria-label={t('groups.overview')} className="flex flex-col gap-4">
      {groups.map((g) => (
        <div key={g.group} className="flex flex-col gap-0.5">
          {collapsed ? (
            <div aria-hidden="true" className="mx-2 mb-1 h-px bg-border first:hidden" />
          ) : (
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t(`groups.${g.group}` as 'groups.sales')}</p>
          )}
          {g.items.map((item) => {
            const active = item.key === activeKey;
            const label = t(`items.${item.key}` as 'items.dashboard');
            const Icon = item.icon;
            const link = (
              <Link
                key={item.key}
                href={item.href}
                title={collapsed ? label : undefined}
                aria-label={collapsed ? label : undefined}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  collapsed ? 'justify-center px-0' : '',
                  active ? 'bg-brand-primary text-brand-primary-fg' : 'text-muted-foreground hover:bg-surface-sunken hover:text-foreground',
                )}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                {collapsed ? null : <span className="truncate">{label}</span>}
              </Link>
            );
            return onNavigate ? (
              <SheetClose asChild key={item.key}>
                {link}
              </SheetClose>
            ) : (
              link
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function OrgSwitcher({ user }: { user: SessionUser }) {
  const t = useTranslations('bo.common.shell');
  const { switchOrganization } = useAuthActions();
  const router = useRouter();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const current = user.organizations.find((o) => o.id === user.organizationId);
  const multiple = user.organizations.length > 1;

  const pick = async (id: string) => {
    if (id === user.organizationId || busy) return;
    setBusy(true);
    try {
      await switchOrganization(id);
      router.replace('/app');
    } catch (e) {
      // e.g. 403 NOT_A_MEMBER after the membership was removed: say so instead of failing silently.
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const label = (
    <>
      <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="hidden max-w-[10rem] truncate text-sm font-semibold sm:inline">{current?.name ?? t('organization')}</span>
      {multiple ? <ChevronsUpDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden="true" /> : null}
    </>
  );
  if (!multiple) return <div className="flex items-center gap-2 px-2">{label}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={t('switchOrg')} disabled={busy}>
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[14rem]">
        <DropdownMenuLabel>{t('switchOrg')}</DropdownMenuLabel>
        {user.organizations.map((o) => (
          <DropdownMenuItem key={o.id} onSelect={() => void pick(o.id)}>
            <span className="flex-1 truncate">{o.name}</span>
            {o.id === user.organizationId ? <Check className="h-4 w-4 text-brand-primary" aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const t = useTranslations('bo.common.shell');
  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('userMenu')}>
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-primary text-xs font-bold text-brand-primary-fg">{initials || '?'}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[15rem]">
        <div className="px-2.5 py-2">
          <p className="truncate text-sm font-semibold">{user.name}</p>
          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          {user.role ? <p className="mt-1 text-xs text-muted-foreground">{t('role')}: {user.role}</p> : null}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {t('signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Notice({ icon: Icon, title, body, children }: { icon: typeof ShieldAlert; title: string; body: string; children?: React.ReactNode }) {
  return (
    <div role="alert" className="mx-auto mt-16 max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-sm">
      <Icon className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <h1 className="mt-3 font-display text-xl font-extrabold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{body}</p>
      {children}
    </div>
  );
}

function Splash({ label }: { label: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background" role="status" aria-label={label}>
      <BrandLoader showLabel />
    </div>
  );
}

/**
 * Backoffice frame: auth guard, permission-aware collapsible sidebar, header (search/palette,
 * organization switcher, language, theme, account) and a per-page access gate. The gate mirrors
 * the API's deny-by-default rules for UX only; the API remains the authority.
 */
export function BackofficeShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('bo.common.shell');
  const router = useRouter();
  const pathname = usePathname();
  const { logout } = useAuthActions();
  const session = useSession();
  const user = session.data;
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => setCollapsed(readCollapsed()), []);
  useEffect(() => {
    if (!session.isLoading && !session.isError && !user) router.replace('/login');
  }, [session.isLoading, session.isError, user, router]);
  useEffect(() => setMobileOpen(false), [pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      } catch {
        /* storage unavailable: the preference just won't persist */
      }
      return !c;
    });
  }, []);

  const signOut = async () => {
    await logout();
    router.replace('/login');
  };

  if (session.isLoading || (!user && !session.isError)) return <Splash label={t('loadingSession')} />;
  if (session.isError) return <div className="mx-auto max-w-md px-4 py-20"><ErrorState error={session.error} onRetry={() => void session.refetch()} /></div>;
  if (!user) return <Splash label={t('loadingSession')} />;

  if (user.role === 'CLIENT') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Notice icon={ShieldAlert} title={t('noAccessTitle')} body={t('customerOnly')}>
          <div className="mt-6 flex justify-center gap-2">
            <Button asChild>
              <Link href="/client-hub">{t('goHub')}</Link>
            </Button>
            <Button variant="outline" onClick={() => void signOut()}>
              {t('signOut')}
            </Button>
          </div>
        </Notice>
      </div>
    );
  }

  const owner = navItemForPath(pathname);
  const blocked = owner && !can(user, owner.permission) ? (moduleDisabled(user, owner.permission) ? 'module' : 'permission') : null;

  return (
    <ToastProvider>
      <ConfirmProvider>
      <div className="min-h-screen bg-background">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-md">
          {t('skip')}
        </a>
        <aside
          className={cn(
            'fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-border bg-surface transition-[width] duration-200 lg:flex',
            collapsed ? 'w-16' : 'w-64',
          )}
        >
          <div className={cn('flex h-14 shrink-0 items-center border-b border-border', collapsed ? 'justify-center' : 'px-4')}>
            <Link href="/app" aria-label="670Biz">
              {collapsed ? <Logo variant="icon" className="h-8" /> : <Logo variant="compact" className="h-8" />}
            </Link>
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-2 pt-3">
            <NavList collapsed={collapsed} />
          </div>
          <div className="border-t border-border p-2">
            <Button variant="ghost" size={collapsed ? 'icon' : 'sm'} className={cn(collapsed ? 'mx-auto flex' : 'w-full justify-start')} onClick={toggleCollapsed} aria-label={collapsed ? t('expand') : t('collapse')} aria-pressed={collapsed}>
              {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" /> : <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden="true" />}
              {collapsed ? null : <span>{t('collapse')}</span>}
            </Button>
          </div>
        </aside>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="overflow-y-auto">
            <div className="flex items-center justify-between">
              <SheetTitle className="sr-only">{t('openMenu')}</SheetTitle>
              <SheetDescription className="sr-only">{t('openMenu')}</SheetDescription>
              <Logo variant="compact" className="h-8" />
              <SheetClose asChild>
                <Button variant="ghost" size="icon" aria-label={t('collapse')}>
                  <X className="h-5 w-5" aria-hidden="true" />
                </Button>
              </SheetClose>
            </div>
            <NavList collapsed={false} onNavigate={() => setMobileOpen(false)} />
          </SheetContent>
        </Sheet>

        <div className={cn('transition-[padding] duration-200', collapsed ? 'lg:pl-16' : 'lg:pl-64')}>
          {user.role === 'DEMO_VIEWER' ? <DemoBanner onExit={logout} /> : null}
          <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur sm:px-6">
            <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label={t('openMenu')}>
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>
            <OrgSwitcher user={user} />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="ml-auto flex h-9 w-full max-w-xs items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm text-muted-foreground transition-colors hover:border-border-strong sm:ml-4 md:ml-auto"
              aria-label={t('search')}
            >
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden flex-1 truncate text-left sm:block">{t('search')}</span>
              <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold md:block">Ctrl K</kbd>
            </button>
            <LanguageSwitcher />
            <ThemeToggle />
            <UserMenu user={user} onSignOut={() => void signOut()} />
          </header>
          <main id="main" tabIndex={-1} className="relative mx-auto max-w-[88rem] overflow-x-clip px-3 py-6 focus-visible:outline-none sm:px-6">
            {blocked === 'permission' ? <Notice icon={ShieldAlert} title={t('noAccessTitle')} body={t('noAccessBody')} /> : null}
            {blocked === 'module' ? <Notice icon={ToggleLeft} title={t('moduleOffTitle')} body={t('moduleOffBody')} /> : null}
            {blocked ? null : children}
          </main>
        </div>
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      </div>
      </ConfirmProvider>
    </ToastProvider>
  );
}
