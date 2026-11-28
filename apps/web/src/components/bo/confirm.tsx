'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@/components/ui/button';

interface ConfirmOptions {
  title?: string;
  body?: string;
  confirmLabel?: string;
  /** Destructive actions render a red confirm button. */
  danger?: boolean;
}
type Confirm = (opts?: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * Promise-based confirmation: `if (await confirm({ danger: true })) remove()`.
 * One dialog instance serves the whole backoffice; focus is trapped and Esc cancels.
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations('bo.common');
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const confirm = useCallback<Confirm>((o = {}) => {
    resolver.current?.(false);
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const settle = (value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOpts(null);
  };
  const ctx = useMemo(() => confirm, [confirm]);

  return (
    <ConfirmContext.Provider value={ctx}>
      {children}
      <Dialog.Root open={opts !== null} onOpenChange={(o) => (o ? undefined : settle(false))}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[65] bg-foreground/40 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[65] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-surface-raised p-6 shadow-lg focus-visible:outline-none">
            <Dialog.Title className="font-display text-lg font-bold">{opts?.title ?? (opts?.danger ? t('confirm.deleteTitle') : t('confirm.title'))}</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-muted-foreground">{opts?.body ?? (opts?.danger ? t('confirm.deleteBody') : '')}</Dialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => settle(false)}>
                {t('actions.cancel')}
              </Button>
              <Button variant={opts?.danger ? 'danger' : 'primary'} size="sm" onClick={() => settle(true)}>
                {opts?.confirmLabel ?? (opts?.danger ? t('actions.delete') : t('actions.confirm'))}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside <ConfirmProvider> (the backoffice shell provides it)');
  return ctx;
}
