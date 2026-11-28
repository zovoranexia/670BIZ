'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { cn } from '@/lib/utils';

type Tone = 'success' | 'error';
interface ToastItem {
  id: number;
  tone: Tone;
  message: string;
}
interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/** Transient feedback. Errors persist longer; the region is an aria-live announcer. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations('bo.common.toast');
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => setItems((cur) => cur.filter((i) => i.id !== id)), []);
  const push = useCallback(
    (tone: Tone, message: string) => {
      const id = ++seq.current;
      setItems((cur) => [...cur.slice(-3), { id, tone, message }]);
      setTimeout(() => dismiss(id), tone === 'error' ? 8000 : 3500);
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(() => ({ success: (m) => push('success', m), error: (m) => push('error', m) }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div aria-live="polite" role="status" className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {items.map((i) => (
          <div
            key={i.id}
            className={cn(
              'pointer-events-auto flex items-start gap-3 rounded-xl border bg-surface-raised p-3.5 text-sm shadow-lg animate-fade-up',
              i.tone === 'error' ? 'border-danger/40' : 'border-success/40',
            )}
          >
            {i.tone === 'error' ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            )}
            <p className="flex-1 break-words">{i.message}</p>
            <button type="button" onClick={() => dismiss(i.id)} aria-label={t('dismiss')} className="rounded p-0.5 text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider> (the backoffice shell provides it)');
  return ctx;
}
