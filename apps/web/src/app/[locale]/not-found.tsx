import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import { Logo } from '@/components/brand/logo';

export default function NotFound() {
  const t = useTranslations('notFound');
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 text-center">
      <Logo variant="icon" className="h-20" />
      <p className="font-display text-7xl font-extrabold text-brand-primary">404</p>
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <p className="max-w-md text-muted-foreground">{t('body')}</p>
      <Button asChild variant="accent">
        <Link href="/">{t('home')}</Link>
      </Button>
    </main>
  );
}
