'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { PlayCircle } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useRouter } from '@/i18n/navigation';
import { useAuthActions, useDemoAvailable } from '@/lib/session';

/**
 * Where the public demo lives, when it is a separate deployment (e.g. https://demo.670biz.tl).
 * Inlined at build time from DEMO_URL in .env. Empty: the demo, if any, runs on this same deployment.
 */
const DEMO_URL = (process.env.NEXT_PUBLIC_DEMO_URL ?? '').trim().replace(/\/+$/, '');

/** Query parameter that tells the demo deployment to start the demo straight away. */
const AUTOSTART_PARAM = 'demo';

type Props = Pick<ButtonProps, 'variant' | 'size' | 'className'> & { onStarted?: () => void };

/**
 * "Try demo".
 * - DEMO_URL set (main website): a link to the separate demo deployment, which starts the demo on arrival.
 * - Otherwise: signs the visitor into the shared, read-only demo company here and opens the backoffice.
 *   Rendered only when this server has the demo switched on (PUBLIC_DEMO_ENABLED); otherwise nothing at all.
 */
export function TryDemoButton(props: Props) {
  return DEMO_URL ? <ExternalDemoLink {...props} /> : <LocalDemoButton {...props} />;
}

function ExternalDemoLink({ variant = 'outline', size = 'sm', className, onStarted }: Props) {
  const t = useTranslations('demo');
  const locale = useLocale();
  return (
    <Button asChild variant={variant} size={size} className={className}>
      <a href={`${DEMO_URL}/${locale}?${AUTOSTART_PARAM}=1`} onClick={() => onStarted?.()}>
        <PlayCircle className="h-4 w-4" aria-hidden="true" />
        {t('tryDemo')}
      </a>
    </Button>
  );
}

function LocalDemoButton({ variant = 'outline', size = 'sm', className, onStarted }: Props) {
  const t = useTranslations('demo');
  const available = useDemoAvailable();
  const { demo } = useAuthActions();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!available) return null;
  const start = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await demo();
      onStarted?.();
      router.push('/app');
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <>
      <Button type="button" variant={variant} size={size} className={className} onClick={() => void start()} disabled={busy}>
        <PlayCircle className="h-4 w-4" aria-hidden="true" />
        {busy ? t('starting') : t('tryDemo')}
      </Button>
      {failed ? <span role="alert" className="text-xs font-medium text-danger">{t('unavailable')}</span> : null}
    </>
  );
}

/**
 * On the demo deployment: a visitor arriving from the main website's "Try demo" link (?demo=1) is signed
 * into the read-only demo and taken to the backoffice without a second click. Does nothing unless this
 * server has the demo switched on, and never on a deployment that itself links out to a demo.
 */
export function DemoAutoStart() {
  const available = useDemoAvailable();
  const { demo } = useAuthActions();
  const router = useRouter();
  const started = useRef(false);

  useEffect(() => {
    if (DEMO_URL || !available || started.current) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get(AUTOSTART_PARAM) !== '1') return;
    started.current = true;
    // Drop the parameter first, so a reload or the back button does not start it again.
    url.searchParams.delete(AUTOSTART_PARAM);
    window.history.replaceState(window.history.state, '', url);
    demo()
      .then(() => router.push('/app'))
      .catch(() => undefined); // The "Try demo" button on the page remains as the fallback.
  }, [available, demo, router]);

  return null;
}
