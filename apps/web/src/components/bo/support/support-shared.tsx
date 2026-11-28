'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Search, X } from 'lucide-react';
import { StatusBadge, useList, useResource } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { ApiError } from '@/lib/http';
import { intlLocale } from '@/lib/format';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------------------------- types

export const TICKET_STATUSES = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const SOURCES = ['WEB', 'PORTAL', 'EMAIL', 'PHONE', 'API', 'INTERNAL'] as const;

export type SlaState = 'none' | 'ok' | 'atRisk' | 'breached' | 'met' | 'paused';
export interface SlaTarget {
  dueAt: string | null;
  state: SlaState;
  remainingMs: number | null;
  metOnTime: boolean | null;
  stopped: boolean;
  totalMs: number | null;
}
export interface TicketSla {
  breached: boolean;
  atRisk: boolean;
  paused: boolean;
  nextDueAt: string | null;
  firstResponse: SlaTarget;
  resolution: SlaTarget;
}

export interface Agent {
  id: string;
  name: string;
  email: string;
  role?: string;
}
export interface DepartmentRef {
  id: string;
  name: string;
}

export interface TicketRow {
  id: string;
  number: string;
  subject: string;
  status: TicketStatus;
  priority: Priority;
  source: string;
  requesterName: string | null;
  requesterEmail: string | null;
  tags: string[];
  department: DepartmentRef | null;
  assignee: { id: string; name: string; email: string } | null;
  contact: { id: string; name: string; email: string | null } | null;
  sla: TicketSla;
  satisfactionRating: number | null;
  lastActivityAt: string;
  createdAt: string;
}

export interface TicketMessage {
  id: string;
  authorType: 'AGENT' | 'CONTACT' | 'SYSTEM';
  isInternal: boolean;
  channel: string;
  createdAt: string;
  emailLogId: string | null;
  body: string;
  event: TicketEvent | null;
  author: { id: string | null; name: string | null } | null;
}
export type TicketEvent =
  | { event: 'status'; from: string; to: string; by?: 'customer' }
  | { event: 'priority'; from: string; to: string }
  | { event: 'department'; from: string | null; to: string | null }
  | { event: 'assignee'; from: { id: string; name: string } | null; to: { id: string; name: string } | null };

export interface TicketDetail extends TicketRow {
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  firstResponseDueAt: string | null;
  resolutionDueAt: string | null;
  relatedInvoiceId: string | null;
  relatedSalesOrderId: string | null;
  projectId: string | null;
  licenseId: string | null;
  hostingSubscriptionId: string | null;
  slaPolicy: { id: string; name: string; priority: Priority; firstResponseMinutes: number; resolutionMinutes: number; businessHoursOnly: boolean } | null;
  links: {
    invoice: { id: string; number?: string; status?: string; currencyCode?: string; total?: string; balanceDue?: string } | null;
    salesOrder: { id: string; number?: string; status?: string } | null;
    project: { id: string; code?: string; name?: string; status?: string } | null;
    license: { id: string; status?: string; supportUntil?: string; keyTail?: string } | null;
    hosting: { id: string; number?: string; status?: string } | null;
  };
  messages: TicketMessage[];
}

export interface Lookups {
  departments: DepartmentRef[];
  agents: Agent[];
}

// ---------------------------------------------------------------------------------------------- data hooks

/** Departments and assignable agents, for pickers (needs only ticket:read). */
export function useLookups(enabled = true) {
  const q = useResource<Lookups>('support-lookups', enabled ? '/support/lookups' : null);
  return { departments: q.data?.departments ?? [], agents: q.data?.agents ?? [], isLoading: q.isLoading };
}

/**
 * Maps `ApiError.details` of a validation failure to { field: message }. A nested path such as `tags.3`
 * (one bad entry of a list) is reported on its top-level field: the forms only render `errors.<field>.message`.
 */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) {
    const field = d.path?.split('.')[0];
    if (field && d.message && !out[field]) out[field] = d.message;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- ticking clock

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let tick = 0;
function subscribe(fn: () => void) {
  listeners.add(fn);
  timer ??= setInterval(() => {
    tick++;
    listeners.forEach((l) => l());
  }, 30_000);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
/** Current time, refreshed every 30 seconds by one shared timer (countdowns in tables stay cheap). */
export function useNow(): number {
  const snapshotTick = useSyncExternalStore(subscribe, () => tick, () => 0);
  const base = useRef(Date.now());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (base.current = Date.now()), [snapshotTick]);
  return snapshotTick === 0 ? base.current : Date.now();
}

/** "2d 4h", "35m", localised with Intl narrow unit display. Always the two most significant non-zero units. */
export function formatDuration(ms: number, locale: string): string {
  const total = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const minutes = total % 60;
  const unit = (value: number, u: 'day' | 'hour' | 'minute') => new Intl.NumberFormat(intlLocale(locale), { style: 'unit', unit: u, unitDisplay: 'narrow' }).format(value);
  const parts: string[] = [];
  if (days) parts.push(unit(days, 'day'));
  if (hours && parts.length < 2) parts.push(unit(hours, 'hour'));
  if (minutes && parts.length < 2 && !days) parts.push(unit(minutes, 'minute'));
  return parts.length ? parts.join(' ') : unit(0, 'minute');
}

// ---------------------------------------------------------------------------------------------- labels and badges

export function useStatusLabel() {
  const t = useTranslations('bo.support');
  return useCallback((s: string) => t(`status.${s}` as 'status.OPEN'), [t]);
}
export function usePriorityLabel() {
  const t = useTranslations('bo.support');
  return useCallback((p: string) => t(`priority.${p}` as 'priority.LOW'), [t]);
}

export function TicketStatusBadge({ status }: { status: string }) {
  const label = useStatusLabel();
  return <StatusBadge status={status} label={label(status)} />;
}

const PRIORITY_TONE = { LOW: 'neutral', MEDIUM: 'info', HIGH: 'warning', URGENT: 'danger' } as const;
export function PriorityBadge({ priority }: { priority: string }) {
  const label = usePriorityLabel();
  return <Badge tone={PRIORITY_TONE[priority as Priority] ?? 'neutral'}>{label(priority)}</Badge>;
}

/** Live view of one SLA target: a running clock is recomputed against the current time, a stopped or paused one is static. */
export function useTargetView(target: SlaTarget): { state: SlaState; ms: number | null } {
  const now = useNow();
  if (!target.dueAt || target.state === 'none') return { state: 'none', ms: null };
  if (target.stopped || target.state === 'paused') return { state: target.state, ms: target.remainingMs };
  const ms = new Date(target.dueAt).getTime() - now;
  if (ms < 0) return { state: 'breached', ms };
  const atRisk = target.totalMs !== null && ms <= target.totalMs * 0.25;
  return { state: atRisk ? 'atRisk' : 'ok', ms };
}

/** One-line SLA summary for list rows: state text plus the time to the next deadline. Never colour only. */
export function SlaBadge({ sla, status }: { sla: TicketSla; status: string }) {
  const t = useTranslations('bo.support.sla');
  const locale = useLocale();
  const now = useNow();
  const final = status === 'RESOLVED' || status === 'CLOSED';
  const next = sla.nextDueAt ? new Date(sla.nextDueAt).getTime() - now : null;
  if (sla.breached) {
    const over = !final && next !== null && next < 0 ? ` · ${formatDuration(next, locale)}` : '';
    return <Badge tone="danger">{t('breached')}{over}</Badge>;
  }
  if (final) return sla.firstResponse.state === 'none' && sla.resolution.state === 'none' ? <span className="text-xs text-muted-foreground">{t('none')}</span> : <Badge tone="success">{t('met')}</Badge>;
  if (sla.paused) return <Badge tone="neutral">{t('paused')}</Badge>;
  if (next === null) return <span className="text-xs text-muted-foreground">{t('none')}</span>;
  if (next < 0) return <Badge tone="danger">{t('breached')} · {formatDuration(next, locale)}</Badge>;
  return <Badge tone={sla.atRisk ? 'warning' : 'info'}>{sla.atRisk ? t('atRisk') : t('onTrack')} · {formatDuration(next, locale)}</Badge>;
}

// ---------------------------------------------------------------------------------------------- customer picker

export interface ContactOption {
  id: string;
  name: string;
  email: string | null;
}

/** Search-as-you-type customer selector (the API caps the search at 100 hits). */
export function ContactPicker({
  id,
  value,
  selected,
  onChange,
  placeholder,
  clearLabel,
  className,
  ...aria
}: {
  id: string;
  value: string | null;
  /** Known label for the current value (so the chip shows before the list loads). */
  selected?: ContactOption | null;
  onChange: (contact: ContactOption | null) => void;
  placeholder: string;
  clearLabel: string;
  className?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}) {
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ContactOption | null>(selected ?? null);
  useEffect(() => {
    const h = setTimeout(() => setDebounced(text.trim()), 250);
    return () => clearTimeout(h);
  }, [text]);
  useEffect(() => {
    if (selected) setPicked(selected);
    if (!value) setPicked(null);
  }, [selected, value]);
  const results = useList<ContactOption>('contacts', '/crm/contacts', { q: debounced, pageSize: 8, isCustomer: true }, { enabled: open && debounced.length > 0 });
  const t = useTranslations('bo.common');

  if (value && picked) {
    return (
      <div className={cn('flex h-11 items-center justify-between gap-2 rounded-lg border border-border-strong bg-surface px-3 text-sm', className)}>
        <span className="min-w-0 truncate">
          <span className="font-medium">{picked.name}</span>
          {picked.email ? <span className="ml-2 text-muted-foreground">{picked.email}</span> : null}
        </span>
        <Button type="button" variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0" aria-label={clearLabel} onClick={() => (setPicked(null), onChange(null))}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    );
  }
  const rows = results.data?.items ?? [];
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open && debounced.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        className="pl-9"
        {...aria}
      />
      {open && debounced.length > 0 ? (
        <ul id={`${id}-list`} role="listbox" aria-label={placeholder} className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-border bg-surface-raised p-1 shadow-lg">
          {results.isLoading ? <li className="px-3 py-2 text-sm text-muted-foreground">{t('table.loading')}</li> : null}
          {!results.isLoading && rows.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">{t('table.noResults')}</li> : null}
          {rows.map((c) => (
            <li key={c.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="flex w-full flex-col rounded-md px-3 py-1.5 text-left text-sm hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:outline-none"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setPicked(c);
                  setText('');
                  setOpen(false);
                  onChange(c);
                }}
              >
                <span className="font-medium">{c.name}</span>
                {c.email ? <span className="text-xs text-muted-foreground">{c.email}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
