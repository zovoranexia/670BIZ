import type { Prisma } from '@prisma/client';
import { unprocessable } from '../common/errors.js';

/** Minimal client surface needed to look up fiscal periods (tenant or plain transaction client). */
export type PeriodDb = Pick<Prisma.TransactionClient, 'fiscalPeriod'>;

/**
 * Friendly pre-check for the closed-period rule. The database trigger remains the real guard
 * (it rejects any journal entry dated inside a CLOSED/LOCKED period), but checking first lets
 * every posting path fail with a stable, translatable domain error instead of a raw DB error.
 */
export async function assertPeriodOpen(db: unknown, organizationId: string, date: Date): Promise<void> {
  const closed = await (db as PeriodDb).fiscalPeriod.findFirst({
    where: { organizationId, status: { in: ['CLOSED', 'LOCKED'] }, startDate: { lte: date }, endDate: { gte: date } },
    select: { name: true },
  });
  if (closed) {
    throw unprocessable('PERIOD_CLOSED', `The fiscal period "${closed.name}" is closed; ${date.toISOString().slice(0, 10)} cannot be posted to. Use a date in an open period.`, { period: closed.name, date: date.toISOString().slice(0, 10) });
  }
}

/** First and last day of a `YYYY-MM` month as `YYYY-MM-DD` strings. */
export function monthBounds(ym: string): { start: string; end: string } {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const end = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${String(end).padStart(2, '0')}` };
}
