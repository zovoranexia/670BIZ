import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Skeleton } from './states';
import { cn } from '@/lib/utils';

/**
 * KPI tile. `value` is pre-formatted text (money is formatted from API decimal strings at the edge);
 * `delta` is a percentage vs the comparison period, shown with an arrow AND text (not colour alone).
 * `goodWhenDown` flips the colour semantics for costs (expenses falling is good).
 */
export function StatCard({
  label,
  value,
  hint,
  delta,
  goodWhenDown = false,
  loading = false,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value?: string;
  hint?: string;
  delta?: number | null;
  goodWhenDown?: boolean;
  loading?: boolean;
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  tone?: 'default' | 'danger' | 'success' | 'warning';
}) {
  const up = (delta ?? 0) >= 0;
  const good = delta === null || delta === undefined ? null : goodWhenDown ? !up : up;
  return (
    <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
        {Icon ? <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> : null}
      </div>
      {loading ? (
        <Skeleton className="mt-3 h-8 w-32" />
      ) : (
        <p className={cn('tabular mt-2 font-display text-2xl font-extrabold', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success', tone === 'warning' && 'text-warning')}>{value ?? '-'}</p>
      )}
      <div className="mt-1 flex min-h-[1.25rem] items-center gap-2 text-xs text-muted-foreground">
        {!loading && delta !== null && delta !== undefined ? (
          <span className={cn('inline-flex items-center gap-0.5 font-semibold', good ? 'text-success' : 'text-danger')}>
            {up ? <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /> : <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />}
            {up ? '+' : '-'}{Math.abs(delta).toFixed(1)}%
          </span>
        ) : null}
        {hint ? <span>{hint}</span> : null}
      </div>
    </div>
  );
}
