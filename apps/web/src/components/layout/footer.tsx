import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Logo } from '@/components/brand/logo';

export function Footer() {
  const t = useTranslations('footer');
  const n = useTranslations('nav');
  const year = new Date().getFullYear();

  const cols = [
    {
      title: t('product'),
      links: [
        { href: '/#modules', label: n('modules') },
        { href: '/#pricing', label: n('pricing') },
        { href: '/#estimator', label: n('estimator') },
        { href: '/#faq', label: n('faq') },
      ],
    },
    {
      title: t('account'),
      links: [
        { href: '/login', label: n('login') },
        { href: '/register', label: n('register') },
        { href: '/client-hub', label: n('clientHub') },
      ],
    },
  ] as const;

  return (
    <footer className="border-t border-border bg-surface">
      <div className="container grid gap-10 py-14 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="max-w-sm">
          <Logo variant="full" className="h-14" />
          <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{t('description')}</p>
        </div>
        {cols.map((c) => (
          <nav key={c.title} aria-label={c.title}>
            <h2 className="text-sm font-bold uppercase tracking-wide text-foreground">{c.title}</h2>
            <ul className="mt-4 space-y-2.5">
              {c.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="text-sm text-muted-foreground transition-colors hover:text-brand-primary">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-border">
        <div className="container flex flex-col items-center justify-between gap-2 py-6 text-xs text-muted-foreground sm:flex-row">
          <p>
            © {year} 670Biz. {t('rights')}
          </p>
          <nav aria-label={t('legalNav')} className="flex gap-4">
            <Link href="/terms" className="transition-colors hover:text-brand-primary">{t('terms')}</Link>
            <Link href="/privacy" className="transition-colors hover:text-brand-primary">{t('privacy')}</Link>
          </nav>
          <p>{t('madeIn')}</p>
        </div>
      </div>
    </footer>
  );
}
