'use client';

import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { boKey, useCan, useList } from '@/components/bo';
import { Select } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';
import { cn } from '@/lib/utils';

// ------------------------------------------------------------------------------------------------ API shapes
export interface Person {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

export const PROJECT_STATUSES = ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const BILLING_TYPES = ['NON_BILLABLE', 'FIXED_PRICE', 'TIME_AND_MATERIAL'] as const;
export const TASK_STATUSES = ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE'] as const;
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];

export interface ProjectRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  contactId: string | null;
  status: (typeof PROJECT_STATUSES)[number];
  billingType: (typeof BILLING_TYPES)[number];
  fixedPrice: string | null;
  hourlyRate: string | null;
  budgetHours: string | null;
  budgetAmount: string | null;
  currencyCode: string | null;
  startDate: string | null;
  endDate: string | null;
  managerId: string | null;
  color: string | null;
  isArchived: boolean;
  contact?: { id: string; name: string } | null;
  manager?: Person | null;
  taskTotal?: number;
  taskDone?: number;
  progress?: number;
  loggedMinutes?: number;
}

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: Priority;
  projectId: string | null;
  milestoneId: string | null;
  parentTaskId: string | null;
  assigneeId: string | null;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  position: number;
  labels: string[];
  completedAt: string | null;
  assignee?: Person | null;
  project?: { id: string; code: string; name: string; color: string | null } | null;
  milestone?: { id: string; name: string } | null;
  subtaskCount: number;
  doneSubtaskCount: number;
  commentCount: number;
}

export interface TimeEntryRow {
  id: string;
  userId: string;
  projectId: string | null;
  taskId: string | null;
  workDate: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMinutes: number;
  description: string | null;
  isBillable: boolean;
  hourlyRate: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'BILLED';
  running: boolean;
  project?: { id: string; code: string; name: string; color: string | null; billingType: string } | null;
  task?: { id: string; title: string } | null;
  user?: Person;
}

// ------------------------------------------------------------------------------------------------ labels
type StatusKind = 'project' | 'task' | 'milestone' | 'time' | 'contract';
export function useStatusLabel(kind: StatusKind) {
  const t = useTranslations('bo.work');
  return (s: string) => t(`status.${kind}.${s}` as 'status.project.ACTIVE');
}
export function usePriorityLabel() {
  const t = useTranslations('bo.work');
  return (s: string) => t(`priority.${s}` as 'priority.LOW');
}

/** Minutes -> "1h 30m". */
export function useDuration() {
  const t = useTranslations('bo.work');
  return (minutes: number): string => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h && m) return t('common.hm', { h, m });
    if (h) return t('common.h', { h });
    return t('common.m', { m });
  };
}

export const priorityTone = (p: string) => (p === 'URGENT' ? 'danger' : p === 'HIGH' ? 'warning' : p === 'MEDIUM' ? 'info' : 'neutral') as 'danger' | 'warning' | 'info' | 'neutral';

// ------------------------------------------------------------------------------------------------ data hooks
export function usePeople() {
  return useQuery({ queryKey: boKey('people', 'work'), queryFn: () => api<{ items: Person[] }>('/work/people'), staleTime: 60_000 });
}

export function useProjectOptions(enabled = true) {
  return useList<ProjectRow>('projects', '/work/projects', { pageSize: 100, archived: 'false', sort: 'name:asc' }, { enabled });
}

export function useCustomerOptions() {
  const can = useCan('contact:read');
  return useList<{ id: string; name: string }>('contacts', '/crm/contacts', { pageSize: 100, isCustomer: true }, { enabled: can });
}

// ------------------------------------------------------------------------------------------------ small UI
export function Avatar({ person, size = 'sm' }: { person: Pick<Person, 'name'> | null | undefined; size?: 'sm' | 'md' }) {
  const initials = (person?.name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <span
      title={person?.name}
      aria-hidden="true"
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-brand-tint font-bold text-brand-primary', size === 'sm' ? 'h-6 w-6 text-[10px]' : 'h-8 w-8 text-xs')}
    >
      {initials}
    </span>
  );
}

export function PersonSelect({ id, value, onChange, allowEmpty = true, emptyLabel, className, ariaLabel, ...aria }: { id?: string; value: string; onChange: (v: string) => void; allowEmpty?: boolean; emptyLabel?: string; className?: string; ariaLabel?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  const t = useTranslations('bo.work');
  const people = usePeople();
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel} className={className} {...aria}>
      {allowEmpty ? <option value="">{emptyLabel ?? t('common.unassigned')}</option> : null}
      {(people.data?.items ?? []).map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </Select>
  );
}

export function ProjectSelect({ id, value, onChange, emptyLabel, className, ariaLabel, ...aria }: { id?: string; value: string; onChange: (v: string) => void; emptyLabel?: string; className?: string; ariaLabel?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  const t = useTranslations('bo.work');
  const projects = useProjectOptions();
  const items = projects.data?.items ?? [];
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel} className={className} {...aria}>
      <option value="">{emptyLabel ?? t('common.noProject')}</option>
      {items.map((p) => (
        <option key={p.id} value={p.id}>
          {p.code} - {p.name}
        </option>
      ))}
    </Select>
  );
}

// ------------------------------------------------------------------------------------------------ form helpers
/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

/** '' -> null for optional text columns. */
export const nz = (v: string): string | null => (v.trim() === '' ? null : v.trim());
export const MONEY_RE = /^\d+(\.\d{1,4})?$/;
/** "1500.2500" -> "1500.25" for an edit field, as a string operation (a Number() round trip would corrupt large amounts). */
export const trimDecimal = (v: string): string => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

export function Segment<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-border bg-surface-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn('rounded-md px-3 py-1.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', value === o.value ? 'bg-surface text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
