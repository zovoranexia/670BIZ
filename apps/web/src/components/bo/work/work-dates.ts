/**
 * Date helpers for the Work screens. Business dates are plain `YYYY-MM-DD` strings (organization-local);
 * instants are only converted at the edges using the organization time zone reported by the API.
 */
import { DEFAULT_TIMEZONE } from '@670biz/shared';

const DAY = 86_400_000;
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`);

export const addDays = (d: string, n: number): string => new Date(utc(d) + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / DAY);
/** A real calendar day (`Date.parse` alone accepts 2025-02-31 and rolls it over to 2025-03-03). */
export const isDateString = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(utc(v)) && new Date(utc(v)).toISOString().slice(0, 10) === v;

/** Offset (local minus UTC, minutes) of a zone at an instant. */
function offsetMinutes(tz: string, at: Date): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** Wall-clock `date` + `HH:mm` in `tz` -> ISO instant (UTC, `Z`). */
export function localToIso(date: string, time: string, tz: string = DEFAULT_TIMEZONE): string {
  const [h, m] = time.split(':').map(Number);
  const base = utc(date) + ((h ?? 0) * 60 + (m ?? 0)) * 60_000;
  const o1 = offsetMinutes(tz, new Date(base));
  let t = base - o1 * 60_000;
  const o2 = offsetMinutes(tz, new Date(t));
  if (o2 !== o1) t = base - o2 * 60_000;
  return new Date(t).toISOString();
}

export function todayIn(tz: string = DEFAULT_TIMEZONE, now = new Date()): string {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(now);
}

/** Monday of the ISO week containing `d`. */
export function weekStartOf(d: string): string {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDays(d, -((dow + 6) % 7));
}

export const monthStartOf = (d: string): string => `${d.slice(0, 7)}-01`;
export function addMonths(d: string, n: number): string {
  const [y, m] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return t.toISOString().slice(0, 10);
}

/** 6x7 (or 5x7) grid of dates covering the month of `anchor`, weeks start on Monday. */
export function monthGrid(anchor: string): string[][] {
  const first = monthStartOf(anchor);
  const start = weekStartOf(first);
  const month = first.slice(0, 7);
  const weeks: string[][] = [];
  for (let w = 0; w < 6; w++) {
    const row = Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i));
    if (w >= 4 && row[0]!.slice(0, 7) > month) break;
    weeks.push(row);
  }
  return weeks;
}

/** Hours/minutes <-> "1:30", "1.5", "90m", "1h30". Returns minutes or null when unparsable. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{1,4}):([0-5]?\d)$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = s.match(/^(\d+)\s*h\s*([0-5]?\d)$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/)) && (m[1] || m[2])) return Math.round(Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0));
  if ((m = s.match(/^\d+(?:\.\d+)?$/))) return Math.round(Number(s) * 60);
  return null;
}

/** Minutes -> "1:30" (grid cells). */
export const clock = (minutes: number): string => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
