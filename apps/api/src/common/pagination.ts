import { DEFAULT_TIMEZONE } from '@670biz/shared';
import { z } from 'zod';

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(120).optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;

export const skipTake = (p: PageQuery) => ({ skip: (p.page - 1) * p.pageSize, take: p.pageSize });
export const paged = <T>(items: T[], total: number, p: PageQuery) => ({
  items,
  meta: { page: p.page, pageSize: p.pageSize, total, totalPages: Math.max(1, Math.ceil(total / p.pageSize)) },
});

/** YYYY-MM-DD calendar date (org-local), validated; stored in @db.Date columns. */
export const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  // Round-trip: JS silently rolls 2026-02-30 over to 2026-03-02, which would store the wrong business date.
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Invalid date');
export const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
/**
 * Today's BUSINESS date (YYYY-MM-DD): the calendar date in `timeZone`, which defaults to the platform default
 * (Asia/Dili, UTC+9). `new Date().toISOString()` is the UTC date, i.e. yesterday for the first 9 hours of every
 * Dili day. Callers that know the organization should pass `org.timezone`; `now` is injectable for tests.
 */
export function todayStr(timeZone: string = DEFAULT_TIMEZONE, now: Date = new Date()): string {
  const format = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try {
    return format(timeZone || DEFAULT_TIMEZONE);
  } catch {
    return format(DEFAULT_TIMEZONE); // unknown IANA zone
  }
}

export const idParam = z.object({ id: z.string().min(1).max(40) });
