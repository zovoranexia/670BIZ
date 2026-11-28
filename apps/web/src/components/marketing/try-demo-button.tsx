'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PlayCircle } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useRouter } from '@/i18n/navigation';
import { useAuthActions, useDemoAvailable } from '@/lib/session';

/**
 * "Try demo": signs the visitor into the shared, read-only demo company and opens the backoffice.
 * Rendered only when the server has the demo switched on (PUBLIC_DEMO_ENABLED); otherwise nothing at all.
 */
export function TryDemoButton({ variant = 'outline', size = 'sm', className, onStarted }: Pick<ButtonProps, 'variant' | 'size' | 'className'> & { onStarted?: () => void }) {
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
