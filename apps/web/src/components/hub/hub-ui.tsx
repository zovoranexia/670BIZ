'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/http';
import { SESSION_KEY } from '@/lib/session';
import { cn } from '@/lib/utils';

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton', className)} aria-hidden="true" />;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-2xl font-extrabold sm:text-3xl">{title}</h1>
        {subtitle ? <p className="mt-1.5 text-muted-foreground">{subtitle}</p> : null}
      </div>
      {actions}
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="rounded-2xl border border-dashed border-border-strong p-12 text-center text-muted-foreground">{children}</div>;
}

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';
const TONES: Record<string, Tone> = {
  ACTIVE: 'success', ONLINE: 'success', PAID: 'success', RESOLVED: 'success', SUCCESS: 'success',
  SENT: 'info', OPEN: 'info', IN_PROGRESS: 'info', PROVISIONING: 'info', MAINTENANCE: 'info',
  VIEWED: 'info', ON_HOLD: 'warning', CLOSED: 'neutral', DECOMMISSIONED: 'neutral',
  PARTIALLY_PAID: 'warning', DEGRADED: 'warning', PAST_DUE: 'warning', SUSPENDED: 'warning', PENDING: 'warning',
  OVERDUE: 'danger', OFFLINE: 'danger', EXPIRED: 'danger', REVOKED: 'danger', CANCELLED: 'danger', VOID: 'danger',
  DRAFT: 'neutral',
};
export function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <Badge tone={TONES[status] ?? 'neutral'}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </Badge>
  );
}

/** Translated load-failure state with a retry. A 401 (refresh failed) drops the session so the shell redirects to /login. */
export function QueryError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useTranslations('hub.errors');
  const qc = useQueryClient();
  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof ApiError ? error.code : '';
  useEffect(() => {
    if (status === 401) qc.setQueryData(SESSION_KEY, null);
  }, [status, qc]);
  const message = code === 'NETWORK_ERROR' ? t('network') : status === 403 ? t('forbidden') : t('generic');
  return (
    <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft p-8 text-center">
      <p className="font-semibold text-danger">{message}</p>
      <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>{t('retry')}</Button>
    </div>
  );
}

export function Meter({ value, label, tone = 'brand' }: { value: number; label: string; tone?: 'brand' | 'warning' | 'danger' }) {
  const color = tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-brand-primary';
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular font-semibold">{value.toFixed(0)}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={cn('h-full rounded-full transition-all', color)} style={{ width: `${Math.min(100, value)}%` }} />
      </div>
    </div>
  );
}
