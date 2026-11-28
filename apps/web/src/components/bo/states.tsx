'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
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
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-xl font-extrabold sm:text-2xl">{title}</h1>
        {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border-strong px-6 py-12 text-center">
      <Inbox className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
      <p className="mt-3 font-semibold">{title}</p>
      {children ? <div className="mt-1 max-w-sm text-sm text-muted-foreground">{children}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Translate an API failure into a message from `bo.common.errors`. */
export function useErrorMessage() {
  const t = useTranslations('bo.common.errors');
  const td = useTranslations('demo');
  return (error: unknown): string => {
    if (!(error instanceof ApiError)) return t('generic');
    if (error.code === 'NETWORK_ERROR') return t('network');
    if (error.code === 'DEMO_READ_ONLY') return td('readOnly');
    if (error.status === 403) return t('forbidden');
    if (error.status === 404) return t('notFound');
    if (error.status === 429) return t('rateLimited');
    if (error.code === 'VALIDATION_ERROR') return t('validation');
    if (error.status === 409) return error.code.includes('DUPLICATE') || error.code.includes('EXISTS') ? t('duplicate') : t('conflict');
    // Business-rule failures (e.g. PERIOD_CLOSED, INSUFFICIENT_STOCK) carry a readable English message from the API.
    if (error.status >= 400 && error.status < 500 && error.message) return error.message;
    return t('generic');
  };
}

/** Load-failure card with retry. A 401 (refresh failed) clears the session so the shell redirects to /login. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations('bo.common');
  const message = useErrorMessage()(error);
  const qc = useQueryClient();
  const status = error instanceof ApiError ? error.status : 0;
  useEffect(() => {
    if (status === 401) qc.setQueryData(SESSION_KEY, null);
  }, [status, qc]);
  return (
    <div role="alert" className="rounded-xl border border-danger/30 bg-danger-soft p-6 text-center">
      <p className="font-semibold text-danger">{message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>
          {t('actions.retry')}
        </Button>
      ) : null}
    </div>
  );
}

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';
const TONES: Record<string, Tone> = {
  ACTIVE: 'success', PAID: 'success', RESOLVED: 'success', COMPLETED: 'success', APPROVED: 'success', ACCEPTED: 'success', WON: 'success', POSTED: 'success', RECEIVED: 'success', DONE: 'success', PUBLISHED: 'success', PRESENT: 'success', SUCCEEDED: 'success', CONVERTED: 'success',
  SENT: 'info', OPEN: 'info', IN_PROGRESS: 'info', VIEWED: 'info', CONFIRMED: 'info', QUALIFIED: 'info', NEW: 'info', TODO: 'info', PLANNED: 'info', CONTACTED: 'info', SCHEDULED: 'info',
  PARTIALLY_PAID: 'warning', PARTIALLY_RECEIVED: 'warning', PENDING: 'warning', ON_HOLD: 'warning', PAST_DUE: 'warning', SUSPENDED: 'warning', WAITING: 'warning', PROPOSAL: 'warning', NEGOTIATION: 'warning', LATE: 'warning', REVIEW: 'warning',
  OVERDUE: 'danger', CANCELLED: 'danger', VOID: 'danger', REJECTED: 'danger', EXPIRED: 'danger', LOST: 'danger', FAILED: 'danger', ABSENT: 'danger', REVOKED: 'danger', DECLINED: 'danger', BOUNCED: 'danger',
  DRAFT: 'neutral', CLOSED: 'neutral', INACTIVE: 'neutral', ARCHIVED: 'neutral', REVERSED: 'neutral',
};
export function StatusBadge({ status, label, tone }: { status: string; label: string; tone?: Tone }) {
  return (
    <Badge tone={tone ?? TONES[status] ?? 'neutral'}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </Badge>
  );
}
