'use client';

import { useEffect, useId, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';
import { Check, Copy, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { ApiError } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useErrorMessage } from '../states';
import { useToast } from '../toast';
import type { Paged } from '../use-api';

/** Wrap a plain array endpoint in the `{ items, meta }` shape DataTable expects (single page). */
export function asPaged<T>(items: T[] | undefined): Paged<T> | undefined {
  if (!items) return undefined;
  return { items, meta: { page: 1, pageSize: Math.max(items.length, 1), total: items.length, totalPages: 1 } };
}

/** `api_key` -> `Api key` (fallback label for permission resources without a translation). */
export function humanize(s: string): string {
  const t = s.replace(/[_.]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <code className={cn('rounded bg-surface-sunken px-1.5 py-0.5 font-mono text-xs text-foreground', className)}>{children}</code>;
}

/** Plain-text error banner for a whole form (field errors are shown beside their inputs). */
export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
      {message}
    </p>
  );
}

/** Label + switch row used for boolean settings. */
export function SwitchRow({ id, label, hint, checked, onCheckedChange, disabled }: { id: string; label: string; hint?: string; checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border px-3.5 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-sm font-medium">
          {label}
        </label>
        {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </div>
  );
}

/**
 * Copy-to-clipboard button with an aria-live confirmation. `value` is only read at click time.
 */
export function CopyButton({ value, label, copiedLabel, failedLabel, size = 'sm', variant = 'outline' }: { value: string; label: string; copiedLabel: string; failedLabel: string; size?: 'sm' | 'md'; variant?: 'outline' | 'primary' }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 3000);
  };
  return (
    <>
      <Button type="button" variant={variant} size={size} onClick={() => void copy()}>
        {state === 'copied' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        {label}
      </Button>
      <span role="status" aria-live="polite" className={cn('text-xs', state === 'failed' ? 'font-medium text-danger' : 'text-muted-foreground', state === 'idle' ? 'sr-only' : '')}>
        {state === 'copied' ? copiedLabel : state === 'failed' ? failedLabel : ''}
      </span>
    </>
  );
}

export interface SecretLabels {
  title: string;
  body: string;
  warning: string;
  label: string;
  copy: string;
  copied: string;
  copyFailed: string;
  confirm: string;
  done: string;
}

function SecretBody({ secret, labels, onDone }: { secret: string; labels: SecretLabels; onDone: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const ackId = useId();
  return (
    <>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning">
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <Dialog.Title className="font-display text-lg font-bold">{labels.title}</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">{labels.body}</Dialog.Description>
        </div>
      </div>
      <p role="note" className="mt-4 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm font-medium text-warning">
        {labels.warning}
      </p>
      <div className="mt-4">
        <label htmlFor={`${ackId}-secret`} className="mb-1.5 block text-sm font-medium">
          {labels.label}
        </label>
        <Input id={`${ackId}-secret`} readOnly value={secret} onFocus={(e) => e.currentTarget.select()} className="h-11 font-mono text-xs" autoComplete="off" spellCheck={false} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <CopyButton value={secret} label={labels.copy} copiedLabel={labels.copied} failedLabel={labels.copyFailed} />
        </div>
      </div>
      <label htmlFor={`${ackId}-ack`} className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm">
        <input id={`${ackId}-ack`} type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" />
        <span>{labels.confirm}</span>
      </label>
      <div className="mt-5 flex justify-end">
        <Button type="button" disabled={!acknowledged} onClick={onDone}>
          {labels.done}
        </Button>
      </div>
    </>
  );
}

/**
 * Modal that shows a secret exactly once. It cannot be dismissed (Esc, outside click) until the user ticks that they
 * copied it. The secret only lives in the caller's state while `secret` is non-null; closing unmounts everything.
 */
export function SecretOnceDialog({ secret, labels, onDone }: { secret: string | null; labels: SecretLabels; onDone: () => void }) {
  return (
    <Dialog.Root open={secret !== null} onOpenChange={() => undefined}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[66] bg-foreground/50 backdrop-blur-sm" />
        <Dialog.Content
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className="fixed left-1/2 top-1/2 z-[66] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-surface-raised p-6 shadow-lg focus-visible:outline-none"
        >
          {secret !== null ? <SecretBody secret={secret} labels={labels} onDone={onDone} /> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Turns an API failure into text for a form banner and copies per-field validation messages from
 * `details: [{ path, message }]` onto the matching react-hook-form fields. `codes` maps API error codes
 * to already-translated messages.
 */
export function useFormErrors<T extends FieldValues>(form: UseFormReturn<T>, codes: Record<string, string> = {}) {
  const generic = useErrorMessage();
  return (e: unknown): string => {
    if (e instanceof ApiError) {
      if (e.code === 'VALIDATION_ERROR' && Array.isArray(e.details)) {
        const known = Object.keys(form.getValues());
        for (const d of e.details as { path?: string; message?: string }[]) {
          const root = String(d.path ?? '').split('.')[0] ?? '';
          if (root && known.includes(root)) form.setError(root as Path<T>, { type: 'server', message: d.message });
        }
      }
      const mapped = codes[e.code];
      if (mapped) return mapped;
    }
    return generic(e);
  };
}

/** Error-toast handler for row actions (delete, retry, ...) with code-specific messages. */
export function useNotifyError(codes: Record<string, string> = {}) {
  const generic = useErrorMessage();
  const toast = useToast();
  return (e: unknown) => {
    const mapped = e instanceof ApiError ? codes[e.code] : undefined;
    toast.error(mapped ?? generic(e));
  };
}

/** Pretty-printed JSON for display in a `<pre>`; never throws. */
export function prettyJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    return String(v);
  }
}

/** Preformatted, scrollable block for payloads. */
export function CodeBlock({ children, label }: { children: string; label: string }) {
  return (
    <pre tabIndex={0} aria-label={label} className="max-h-72 overflow-auto rounded-lg border border-border bg-surface-sunken p-3 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </pre>
  );
}

/** Definition row used in detail sheets. */
export function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-2 border-b border-border py-2 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words">{children}</dd>
    </div>
  );
}
