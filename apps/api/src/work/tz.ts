/**
 * Time-zone helpers for the Work module. Instants are always stored in UTC; "business" dates
 * (YYYY-MM-DD) and wall-clock times are interpreted in the ORGANIZATION time zone (default Asia/Dili).
 * Uses Intl only (no dependency); Asia/Dili has no DST, but the maths is correct for DST zones too.
 */

const DAY = 86_400_000;

/** Offset (local minus UTC) in minutes of `tz` at the given instant. */
export function tzOffsetMinutes(tz: string, at: Date): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

export const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** The UTC instant at which the wall clock in `tz` reads `date` `time` (HH:mm). */
export function localToInstant(date: string, time: string, tz: string): Date {
  const [h, m] = time.split(':').map(Number);
  const base = Date.parse(`${date}T00:00:00Z`) + ((h ?? 0) * 60 + (m ?? 0)) * 60_000;
  const off1 = tzOffsetMinutes(tz, new Date(base));
  let t = base - off1 * 60_000;
  const off2 = tzOffsetMinutes(tz, new Date(t));
  if (off2 !== off1) t = base - off2 * 60_000;
  return new Date(t);
}

/** Local calendar date + wall-clock time of an instant in `tz`. */
export function instantToLocal(at: Date, tz: string): { date: string; time: string } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export const addDaysStr = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Whole days from `a` to `b` (both YYYY-MM-DD). */
export const diffDays = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

/** Today's date in the organization time zone. */
export const todayIn = (tz: string, now = new Date()): string => instantToLocal(now, tz).date;

/** Monday (YYYY-MM-DD) of the ISO week containing `date`. */
export function weekStartOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDaysStr(date, -((dow + 6) % 7));
}
