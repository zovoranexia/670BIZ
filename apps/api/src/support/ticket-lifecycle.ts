/**
 * Pure ticket rules: status transitions (with the timestamps they own), SLA pause
 * accounting, SLA due-date math (calendar and business hours) and SLA evaluation.
 * No I/O here so every rule can be unit-tested.
 */

export type TicketStatusName = 'OPEN' | 'PENDING' | 'IN_PROGRESS' | 'ON_HOLD' | 'RESOLVED' | 'CLOSED';
export type PriorityName = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export const TICKET_STATUSES: readonly TicketStatusName[] = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED'];
/** Not yet resolved. */
export const ACTIVE_STATUSES: readonly TicketStatusName[] = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD'];
/** The SLA clock is paused while the ticket waits on the customer or on a third party. */
export const PAUSING_STATUSES: readonly TicketStatusName[] = ['PENDING', 'ON_HOLD'];
export const FINAL_STATUSES: readonly TicketStatusName[] = ['RESOLVED', 'CLOSED'];

export const isFinal = (s: string) => (FINAL_STATUSES as readonly string[]).includes(s);
export const isPausing = (s: string) => (PAUSING_STATUSES as readonly string[]).includes(s);

const MIN = 60_000;
const DAY = 86_400_000;

// ------------------------------------------------------------------ SLA pause bookkeeping (kept in Ticket.customFields._sla)

export interface SlaMeta {
  /** Set while the ticket is in a pausing status. */
  pausedAt: Date | null;
  /** Total milliseconds the clock has already been paused (added to both due dates). */
  pausedMs: number;
}

export function readSlaMeta(customFields: unknown): SlaMeta {
  const raw = (customFields && typeof customFields === 'object' ? (customFields as Record<string, unknown>)._sla : null) as { pausedAt?: string | null; pausedMs?: number } | null;
  const pausedAt = raw?.pausedAt ? new Date(raw.pausedAt) : null;
  return { pausedAt: pausedAt && !Number.isNaN(pausedAt.getTime()) ? pausedAt : null, pausedMs: typeof raw?.pausedMs === 'number' && raw.pausedMs > 0 ? Math.floor(raw.pausedMs) : 0 };
}

/** Writes the pause bookkeeping back without touching other custom fields. */
export function writeSlaMeta(customFields: unknown, meta: SlaMeta): Record<string, unknown> {
  const base = customFields && typeof customFields === 'object' && !Array.isArray(customFields) ? { ...(customFields as Record<string, unknown>) } : {};
  base._sla = { pausedAt: meta.pausedAt ? meta.pausedAt.toISOString() : null, pausedMs: meta.pausedMs };
  return base;
}

// ------------------------------------------------------------------ status transitions

export interface LifecycleState {
  status: TicketStatusName;
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  firstResponseDueAt: Date | null;
  resolutionDueAt: Date | null;
  sla: SlaMeta;
}

/**
 * Applies a status change and returns the new state. Invariants:
 *  - resolvedAt is set exactly while the status is RESOLVED or CLOSED (kept from the first resolution), cleared on reopen;
 *  - closedAt is set exactly while the status is CLOSED;
 *  - leaving a pausing status pushes the due dates out by the time spent paused.
 */
export function transition(s: LifecycleState, next: TicketStatusName, now: Date): LifecycleState {
  if (s.status === next) return s;
  const out: LifecycleState = { ...s, status: next, sla: { ...s.sla } };

  const wasPaused = s.sla.pausedAt !== null;
  const nowPaused = isPausing(next);
  if (!wasPaused && nowPaused) {
    out.sla.pausedAt = now;
  } else if (wasPaused && !nowPaused) {
    const shift = Math.max(0, now.getTime() - s.sla.pausedAt!.getTime());
    out.sla.pausedAt = null;
    out.sla.pausedMs = s.sla.pausedMs + shift;
    if (s.firstResponseDueAt && !s.firstRespondedAt) out.firstResponseDueAt = new Date(s.firstResponseDueAt.getTime() + shift);
    if (s.resolutionDueAt) out.resolutionDueAt = new Date(s.resolutionDueAt.getTime() + shift);
  }

  if (next === 'RESOLVED') {
    out.resolvedAt = s.resolvedAt ?? now;
    out.closedAt = null;
  } else if (next === 'CLOSED') {
    out.resolvedAt = s.resolvedAt ?? now;
    out.closedAt = s.closedAt ?? now;
  } else {
    out.resolvedAt = null;
    out.closedAt = null;
  }
  return out;
}

// ------------------------------------------------------------------ business hours

export interface BusinessHours {
  /** 0 = Sunday ... 6 = Saturday. */
  days: number[];
  startMinute: number;
  endMinute: number;
  timezone: string;
}

export const DEFAULT_BUSINESS_HOURS: Omit<BusinessHours, 'timezone'> = { days: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 17 * 60 };

/** Reads `settings.support.businessHours` ({ days, start: "09:00", end: "17:00" }) with safe fallbacks. */
export function businessHoursFromSettings(settings: unknown, timezone: string): BusinessHours {
  const raw = (settings && typeof settings === 'object' ? ((settings as Record<string, unknown>).support as Record<string, unknown> | undefined)?.businessHours : null) as { days?: unknown; start?: unknown; end?: unknown } | null | undefined;
  const clock = (v: unknown): number | null => {
    const m = typeof v === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v) : null;
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const days = Array.isArray(raw?.days) ? [...new Set((raw.days as unknown[]).filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))].sort() : [];
  const start = clock(raw?.start);
  const end = clock(raw?.end);
  const ok = days.length > 0 && start !== null && end !== null && end > start;
  return ok ? { days, startMinute: start, endMinute: end, timezone } : { ...DEFAULT_BUSINESS_HOURS, timezone };
}

/** Offset of `tz` from UTC at the instant `at`, in ms (positive east of Greenwich). Unknown zones fall back to UTC. */
export function tzOffsetMs(at: Date, tz: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
    const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const wall = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
    return wall - Math.floor(at.getTime() / 1000) * 1000;
  } catch {
    return 0;
  }
}

/** `start` + `minutes` of working time inside the business-hours window of the organization's time zone. */
export function addBusinessMinutes(start: Date, minutes: number, bh: BusinessHours): Date {
  if (minutes <= 0) return new Date(start);
  const offset = tzOffsetMs(start, bh.timezone);
  let wall = start.getTime() + offset; // wall-clock time of the zone, expressed as if it were UTC
  let remaining = minutes * MIN;
  for (let guard = 0; guard < 4000; guard++) {
    const day = Math.floor(wall / DAY);
    const weekday = new Date(day * DAY).getUTCDay();
    if (bh.days.includes(weekday)) {
      const open = day * DAY + bh.startMinute * MIN;
      const close = day * DAY + bh.endMinute * MIN;
      const cur = Math.max(wall, open);
      if (cur < close) {
        const available = close - cur;
        if (remaining <= available) {
          const resultWall = cur + remaining;
          return new Date(resultWall - tzOffsetMs(new Date(resultWall - offset), bh.timezone));
        }
        remaining -= available;
      }
    }
    wall = (day + 1) * DAY;
  }
  throw new Error('Business hours window never opens');
}

export const addCalendarMinutes = (start: Date, minutes: number) => new Date(start.getTime() + minutes * MIN);

export interface PolicyTargets {
  firstResponseMinutes: number;
  resolutionMinutes: number;
  businessHoursOnly: boolean;
}

/** Due dates measured from the ticket's creation, plus the time the clock has already been paused. */
export function computeDueDates(createdAt: Date, policy: PolicyTargets, bh: BusinessHours, pausedMs = 0): { firstResponseDueAt: Date; resolutionDueAt: Date } {
  const add = (m: number) => (policy.businessHoursOnly ? addBusinessMinutes(createdAt, m, bh) : addCalendarMinutes(createdAt, m));
  return { firstResponseDueAt: new Date(add(policy.firstResponseMinutes).getTime() + pausedMs), resolutionDueAt: new Date(add(policy.resolutionMinutes).getTime() + pausedMs) };
}

// ------------------------------------------------------------------ SLA evaluation

export type SlaState = 'none' | 'ok' | 'atRisk' | 'breached' | 'met' | 'paused';

export interface SlaTarget {
  dueAt: Date | null;
  state: SlaState;
  /** Milliseconds left (negative once overdue / when it was met late). Null without a target. */
  remainingMs: number | null;
  /** True when the target was reached (or is still open) inside its due date. */
  metOnTime: boolean | null;
  /** The clock has stopped (response given / ticket resolved): `remainingMs` is final. */
  stopped: boolean;
  /** Allowed time from creation to the due date; lets a client recompute "at risk" against a live clock. */
  totalMs: number | null;
}

export interface SlaInput {
  createdAt: Date;
  status: string;
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  firstResponseDueAt: Date | null;
  resolutionDueAt: Date | null;
  pausedAt: Date | null;
}

/** A target is "at risk" once less than this share of its allowed time remains. */
export const AT_RISK_FRACTION = 0.25;

function target(dueAt: Date | null, createdAt: Date, stopAt: Date | null, pausedAt: Date | null, now: Date): SlaTarget {
  if (!dueAt) return { dueAt: null, state: 'none', remainingMs: null, metOnTime: null, stopped: false, totalMs: null };
  const total = Math.max(1, dueAt.getTime() - createdAt.getTime());
  if (stopAt) {
    const remaining = dueAt.getTime() - stopAt.getTime();
    return { dueAt, state: remaining >= 0 ? 'met' : 'breached', remainingMs: remaining, metOnTime: remaining >= 0, stopped: true, totalMs: total };
  }
  const reference = pausedAt ?? now;
  const remaining = dueAt.getTime() - reference.getTime();
  if (remaining < 0) return { dueAt, state: 'breached', remainingMs: remaining, metOnTime: false, stopped: false, totalMs: total };
  if (pausedAt) return { dueAt, state: 'paused', remainingMs: remaining, metOnTime: true, stopped: false, totalMs: total };
  return { dueAt, state: remaining <= total * AT_RISK_FRACTION ? 'atRisk' : 'ok', remainingMs: remaining, metOnTime: true, stopped: false, totalMs: total };
}

export interface SlaEvaluation {
  firstResponse: SlaTarget;
  resolution: SlaTarget;
  breached: boolean;
  atRisk: boolean;
  /** Earliest open deadline (what the agent should look at next); null when nothing is pending. */
  nextDueAt: Date | null;
}

export function evaluateSla(i: SlaInput, now: Date): SlaEvaluation {
  const pausedAt = isPausing(i.status) ? i.pausedAt : null;
  // A ticket resolved without any reply stops the first-response clock at resolution.
  const firstStop = i.firstRespondedAt ?? i.resolvedAt;
  const firstResponse = target(i.firstResponseDueAt, i.createdAt, firstStop, pausedAt, now);
  const resolution = target(i.resolutionDueAt, i.createdAt, i.resolvedAt, pausedAt, now);
  const breached = firstResponse.state === 'breached' || resolution.state === 'breached';
  const atRisk = !breached && (firstResponse.state === 'atRisk' || resolution.state === 'atRisk');
  const pending: Date[] = [];
  if (i.firstResponseDueAt && !firstStop) pending.push(i.firstResponseDueAt);
  if (i.resolutionDueAt && !i.resolvedAt) pending.push(i.resolutionDueAt);
  const nextDueAt = pending.length ? new Date(Math.min(...pending.map((d) => d.getTime()))) : null;
  return { firstResponse, resolution, breached, atRisk, nextDueAt };
}
