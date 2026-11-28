'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy, X } from 'lucide-react';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/form';
import { ApiError } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useApiMutation, useErrorMessage, useToast } from '@/components/bo';

/** Shared helpers of the second half of the Platform area (releases, hosting, pricing). */

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';

/** Status -> badge tone for enums the kit's StatusBadge does not know (the text always carries the meaning). */
const TONES: Record<string, Tone> = {
  PROVISIONING: 'info', ACTIVE: 'success', PAST_DUE: 'warning', SUSPENDED: 'warning', CANCELLED: 'danger',
  ONLINE: 'success', DEGRADED: 'warning', OFFLINE: 'danger', MAINTENANCE: 'info', DECOMMISSIONED: 'neutral',
  SUCCESS: 'success', FAILED: 'danger', PUBLISHED: 'success', DRAFT: 'neutral', STABLE: 'brand', BETA: 'warning',
};
export const toneFor = (status: string): Tone => TONES[status] ?? 'neutral';

export const DECIMAL_RE = /^\d+(\.\d{1,4})?$/;
export const PCT_RE = /^\d{1,3}(\.\d{1,2})?$/;
export const INT_RE = /^\d+$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}$/;
export const SHA256_RE = /^[a-fA-F0-9]{64}$/;

/** Same rule as the API: a relative path without `..`, backslashes or a drive letter. */
export const isSafeStorageKey = (k: string) => k.length > 0 && k.length <= 300 && !k.includes('\0') && !k.includes('..') && !k.includes('\\') && !k.startsWith('/') && !/^[a-zA-Z]:/.test(k);

/** "59.9700" -> "59.97" (string only, no float math): keeps at least two decimals, drops padding zeros. */
export function trimDecimal(v: string | null | undefined): string {
  if (!v) return '';
  if (!v.includes('.')) return v;
  const [int, frac = ''] = v.split('.');
  const trimmed = frac.replace(/0+$/, '');
  return `${int}.${trimmed.padEnd(2, '0')}`;
}

export function humanSize(bytes: number | null | undefined, locale: string): string {
  if (bytes === null || bytes === undefined) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i === 0 ? 0 : 1 }).format(n)} ${units[i]}`;
}

/** `<input type="date">` value <-> ISO string. */
export const isoToDateInput = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');
export const dateInputToIso = (v: string) => (v ? `${v}T00:00:00.000Z` : null);
/** `<input type="datetime-local">` value (browser local time) <-> ISO string. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const localInputToIso = (v: string) => (v ? new Date(v).toISOString() : null);

export const emptyToNull = (v: string): string | null => {
  const t = v.trim();
  return t === '' ? null : t;
};

/** Blank-able numeric text field: '' -> null, otherwise an integer. Callers validate with INT_RE first. */
export const intOrNull = (v: string): number | null => (v.trim() === '' ? null : Number.parseInt(v, 10));

/** Copy-to-clipboard button with an accessible confirmation. */
export function CopyButton({ value, label, copiedLabel }: { value: string; label: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-8 w-8"
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard unavailable: the value stays selectable on screen */
        }
      }}
    >
      {copied ? <Check className="h-4 w-4 text-success" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      <span className="sr-only" aria-live="polite">{copied ? copiedLabel : ''}</span>
    </Button>
  );
}

/** Term / description list row. */
export function DetailRow({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:gap-4', className)}>
      <dt className="w-44 shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

/** Labelled switch (the label is the accessible name; the hint is described-by). */
export function SwitchField({ label, hint, checked, onCheckedChange, disabled }: { label: string; hint?: string; checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border px-3.5 py-3">
      <div className="min-w-0">
        <Label htmlFor={id} className="mb-0">{label}</Label>
        {hint ? <p id={`${id}-hint`} className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} />
    </div>
  );
}

/** Percentage meter: the number is always printed, the bar is decoration. Display math only. */
export function PercentBar({ label, value }: { label: string; value: string | null | undefined }) {
  const n = value === null || value === undefined ? null : Math.max(0, Math.min(100, Number.parseFloat(value)));
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-semibold text-muted-foreground">{label}</span>
        <span className="tabular font-semibold">{n === null || Number.isNaN(n) ? '-' : `${trimDecimal(value ?? '')}%`}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
        <div className="h-full rounded-full bg-brand-primary" style={{ width: `${n === null || Number.isNaN(n) ? 0 : n}%` }} />
      </div>
    </div>
  );
}

/** API validation details (`[{ path, message }]`) -> react-hook-form errors, for the field names the form knows. */
export function applyApiFieldErrors<T extends FieldValues>(e: unknown, setError: UseFormSetError<T>, fields: readonly string[], map: Record<string, string> = {}): boolean {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return false;
  let applied = false;
  for (const d of e.details as { path?: string; message?: string }[]) {
    const root = (d.path ?? '').split('.')[0] ?? '';
    const field = map[root] ?? root;
    if (fields.includes(field)) {
      setError(field as Path<T>, { type: 'server', message: d.message ?? '' });
      applied = true;
    }
  }
  return applied;
}

/**
 * Mutation whose failures are translated by business-rule code (`codes`) before falling back to the generic
 * message. Form screens pass `quiet` to render field errors inline instead of toasting validation failures.
 */
export function useCodedMutation<TVars, TRes = unknown>(opts: {
  resource: string | string[];
  mutationFn: (vars: TVars) => Promise<TRes>;
  codes?: Record<string, string>;
  successMessage?: string | ((res: TRes, vars: TVars) => string);
  onSuccess?: (res: TRes, vars: TVars) => void;
  /** Do not toast API validation errors (the form shows them inline). */
  quiet?: boolean;
}) {
  const toast = useToast();
  const generic = useErrorMessage();
  const t = useTranslations('bo.common.errors');
  return useApiMutation<TVars, TRes>({
    resource: opts.resource,
    successMessage: opts.successMessage,
    onSuccess: opts.onSuccess,
    silentError: true,
    mutationFn: async (v) => {
      try {
        return await opts.mutationFn(v);
      } catch (e) {
        if (e instanceof ApiError && opts.codes?.[e.code]) toast.error(opts.codes[e.code]!);
        else if (!(opts.quiet && e instanceof ApiError && e.code === 'VALIDATION_ERROR')) toast.error(e instanceof ApiError && e.code === 'DUPLICATE' ? t('duplicate') : generic(e));
        throw e;
      }
    },
  });
}

/** Row of string inputs added/removed by the user (features, requirements). Layout helper only. */
export function RowShell({ children, onRemove, removeLabel }: { children: React.ReactNode; onRemove: () => void; removeLabel: string }) {
  return (
    <div className="flex items-start gap-2">
      <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">{children}</div>
      <Button type="button" variant="ghost" size="sm" className="mt-0.5 h-11 shrink-0" onClick={onRemove} aria-label={removeLabel}>
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
