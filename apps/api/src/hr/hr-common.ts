import { Prisma } from '@prisma/client';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { forbidden } from '../common/errors.js';
import { D, type Dec } from '../common/money.js';

/** Permission + module check usable inside services (the guard only sees the route's declared keys). */
export function can(ctx: AuthContext, key: PermissionKey): boolean {
  const mod = moduleOfPermission(key);
  return ctx.permissions.has(key) && (mod === 'CORE' || ctx.modules.has(mod));
}
export function assertCan(ctx: AuthContext, key: PermissionKey) {
  if (!can(ctx, key)) throw forbidden('MISSING_PERMISSION', `Missing permission: ${key}`);
}

// ------------------------------------------------------------------ money
export const m4 = (v: Prisma.Decimal.Value | null | undefined): string => D(v ?? 0).toFixed(4);
/** Payroll amounts are rounded half-up to the cent, once per line, so every total is an exact sum of cents. */
export const r2 = (v: Prisma.Decimal.Value): Dec => D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

// ------------------------------------------------------------------ calendar dates (YYYY-MM-DD, UTC arithmetic)
export const ymd = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
export const ymdReq = (d: Date): string => d.toISOString().slice(0, 10);
export const parseYmd = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
export function addDays(s: string, n: number): string {
  const d = parseYmd(s);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** ISO weekday: Monday = 1 ... Sunday = 7. */
export function isoWeekday(s: string): number {
  const w = parseYmd(s).getUTCDay();
  return w === 0 ? 7 : w;
}
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push(d);
    if (out.length > 800) break; // hard stop: callers validate ranges, this only guards runaway loops
  }
  return out;
}
export const maxDate = (a: string, b: string) => (a > b ? a : b);
export const minDate = (a: string, b: string) => (a < b ? a : b);

/** Working days in [from, to]: weekdays in `workDays` that are not public holidays. */
export function countWorkingDays(from: string, to: string, workDays: readonly number[], holidays: ReadonlySet<string>): number {
  let n = 0;
  for (const d of eachDate(from, to)) if (workDays.includes(isoWeekday(d)) && !holidays.has(d)) n++;
  return n;
}
/** Scheduled weekdays in [from, to] ignoring holidays (holidays are paid days in payroll). */
export function countWeekdays(from: string, to: string, workDays: readonly number[]): number {
  if (from > to) return 0;
  let n = 0;
  for (const d of eachDate(from, to)) if (workDays.includes(isoWeekday(d))) n++;
  return n;
}

// ------------------------------------------------------------------ time zones
function tzParts(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(date)) p[part.type] = part.value;
  return p;
}
/** Local calendar date and minutes-since-midnight of an instant in the organization time zone. */
export function localParts(date: Date, tz: string): { date: string; minutes: number } {
  const p = tzParts(date, tz);
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
function tzOffsetMinutes(tz: string, at: Date): number {
  const p = tzParts(at, tz);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}
/** Local wall-clock time ("HH:MM" on a date) in `tz` to a UTC instant. */
export function zonedToUtc(date: string, hhmm: string, tz: string): Date {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h, m);
  let utc = guess - tzOffsetMinutes(tz, new Date(guess)) * 60000;
  utc = guess - tzOffsetMinutes(tz, new Date(utc)) * 60000;
  return new Date(utc);
}
/** Today's business date (YYYY-MM-DD) in the organization time zone: `todayStr()` is UTC, which is the previous day for the first 9 hours of a Dili day. */
export const orgToday = (tz: string): string => localParts(new Date(), tz).date;
export const hhmmToMinutes = (s: string): number => {
  const [h, m] = s.split(':').map(Number) as [number, number];
  return h * 60 + m;
};

// ------------------------------------------------------------------ CSV (formula-injection safe)
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells: unknown[]) => cells.map(csvCell).join(',');
