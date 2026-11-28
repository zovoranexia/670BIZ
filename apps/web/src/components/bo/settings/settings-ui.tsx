'use client';

import { useTranslations } from 'next-intl';
import { Lock } from 'lucide-react';
import { useApiMutation, useErrorMessage, useToast } from '@/components/bo';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError } from '@/lib/http';
import { cn } from '@/lib/utils';

/** Titled card used by every settings form section. */
export function SectionCard({ title, description, children, className }: { title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="p-4 pt-2">{children}</CardContent>
    </Card>
  );
}

/** Explains why a screen is view-only for the signed-in user. */
export function ReadOnlyNote() {
  const t = useTranslations('bo.settings.common');
  return (
    <p role="note" className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">
      <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
      {t('readOnly')}
    </p>
  );
}

/** Two-column responsive grid for form fields. */
export function FieldGrid({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('grid gap-4 sm:grid-cols-2', className)}>{children}</div>;
}

/**
 * Message for an API failure: business-rule codes owned by Settings (LAST_OWNER, ROLE_IN_USE, ...) are
 * translated; everything else falls back to the shared `bo.common.errors` mapping.
 */
export function useSettingsError() {
  const t = useTranslations('bo.settings.common.codes');
  const fallback = useErrorMessage();
  return (e: unknown): string => {
    if (e instanceof ApiError && e.code !== 'VALIDATION_ERROR' && t.has(e.code as never)) {
      const d = (e.details ?? {}) as { ratio?: number; minimum?: number };
      return t(e.code as 'LAST_OWNER', { ratio: d.ratio ?? 0, minimum: d.minimum ?? 4.5 });
    }
    return fallback(e);
  };
}

/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

/** Initials avatar for people lists. */
export function Initials({ name }: { name: string }) {
  const text = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-xs font-bold text-brand-primary">
      {text || '?'}
    </span>
  );
}

/** Contrast helpers: same WCAG formula as apps/api/src/organizations/contrast.ts (white text on the colour). */
const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
export const HEX = /^#[0-9a-fA-F]{6}$/;
export function contrastWithWhite(hex: string): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return 0;
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => channel(parseInt(h, 16))) as [number, number, number];
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (l + 0.05);
}
export const MIN_TEXT_CONTRAST = 4.5;

/** Role label: system roles are translated by key, custom roles show their own name. */
export function useRoleLabel() {
  const t = useTranslations('bo.settings.roles.system');
  return (r: { key: string; name: string; isSystem: boolean }): string => (r.isSystem && t.has(r.key as never) ? t(r.key as 'OWNER') : r.name);
}

/** useApiMutation whose failures are shown as a toast with Settings-aware (code translated) messages. */
export function useSettingsMutation<V, R = unknown>(opts: Parameters<typeof useApiMutation<V, R>>[0]) {
  const m = useApiMutation<V, R>({ ...opts, silentError: true });
  const toast = useToast();
  const message = useSettingsError();
  return {
    isPending: m.isPending,
    run: (vars: V, cb?: { onSuccess?: (res: R) => void; onError?: (e: unknown) => void }) =>
      m.mutate(vars, {
        onSuccess: (res) => cb?.onSuccess?.(res),
        onError: (e) => {
          toast.error(message(e));
          cb?.onError?.(e);
        },
      }),
  };
}
