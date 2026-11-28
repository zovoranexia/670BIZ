'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/http';
import { ErrorState, useResource, type Paged } from '@/components/bo';

/** 403 from a platform endpoint means "not the vendor organization": show a specific translated message. */
export function PlatformError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations('bo.platform.shared');
  if (error instanceof ApiError && error.status === 403) {
    return (
      <div role="alert" className="rounded-xl border border-border-strong bg-surface-sunken p-6 text-center">
        <p className="font-semibold">{t('noAccessTitle')}</p>
        <p className="mt-1 text-sm text-muted-foreground">{t('noAccess')}</p>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

interface MemberRow {
  userId: string;
  status: string;
  user: { id: string; name: string; email: string };
}

/** Active members of the organization, for assignee pickers. Fails soft: names are then simply unknown. */
export function useMembers() {
  const q = useResource<Paged<MemberRow>>('platform', '/members?pageSize=100&status=ACTIVE', ['members']);
  const list = useMemo(() => (q.data?.items ?? []).map((m) => ({ id: m.userId, name: m.user.name })), [q.data]);
  const nameOf = useMemo(() => {
    const map = new Map(list.map((m) => [m.id, m.name]));
    return (id: string | null | undefined) => (id ? (map.get(id) ?? null) : null);
  }, [list]);
  return { members: list, nameOf, loading: q.isLoading };
}

/** `<dt>/<dd>` pair for read-only detail grids. */
export function Detail({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children ?? '-'}</dd>
    </div>
  );
}

export function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Copy-to-clipboard button with an aria-live confirmation. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useTranslations('bo.platform.shared');
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-8"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      <span>{label}</span>
      <span className="sr-only" role="status" aria-live="polite">{done ? t('copied') : ''}</span>
    </Button>
  );
}

/** Date-only value from an ISO timestamp (`YYYY-MM-DD`), for `<input type="date">`. */
export const isoDay = (v: string | null | undefined) => (v ? v.slice(0, 10) : '');

export const PLAN_MODELS = ['PERPETUAL_LICENSE', 'MANAGED_HYBRID'] as const;
