import { D, r4, ZERO, type Dec } from '../common/money.js';

export type DepreciationMethod = 'STRAIGHT_LINE' | 'DECLINING_BALANCE';

export interface AssetTerms {
  /** In-service date `YYYY-MM-DD`: depreciation starts in this calendar month (full-month convention). */
  purchaseDate: string;
  cost: Dec;
  salvage: Dec;
  lifeMonths: number;
  method: DepreciationMethod;
}

export interface ScheduleRow {
  /** 1-based month index within the useful life. */
  n: number;
  /** Calendar month `YYYY-MM`. */
  period: string;
  /** Last day of the month `YYYY-MM-DD` (the FixedAssetDepreciation.periodDate). */
  periodDate: string;
  amount: Dec;
  accumulated: Dec;
  bookValue: Dec;
}

/** `YYYY-MM` of the asset's first depreciation month plus `offset` months. */
function monthAt(purchaseDate: string, offset: number): { period: string; periodDate: string } {
  const y = Number(purchaseDate.slice(0, 4));
  const m = Number(purchaseDate.slice(5, 7)) - 1 + offset;
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const mm = String(month + 1).padStart(2, '0');
  return { period: `${year}-${mm}`, periodDate: `${year}-${mm}-${String(last).padStart(2, '0')}` };
}

/**
 * Complete depreciation schedule, computed with exact decimals (rounded half-up to 4 dp per month).
 * The schedule depends only on the asset terms, so it can be regenerated at any time and a posted
 * period always equals the schedule row for that month. The sum of all rows is exactly cost - salvage.
 *
 *  - STRAIGHT_LINE: (cost - salvage) / life per month; the last month absorbs the rounding remainder.
 *  - DECLINING_BALANCE: double-declining (2 / life per month on the opening book value), switching to
 *    straight-line over the remaining months once that gives a larger charge, never below salvage value.
 */
export function buildSchedule(t: AssetTerms): ScheduleRow[] {
  const base = t.cost.minus(t.salvage);
  const rows: ScheduleRow[] = [];
  let accumulated = ZERO;
  for (let n = 1; n <= t.lifeMonths; n++) {
    const bookBefore = t.cost.minus(accumulated);
    const remainingBase = base.minus(accumulated);
    let amount: Dec;
    if (n === t.lifeMonths) {
      amount = remainingBase; // final month: exactly what is left
    } else if (t.method === 'DECLINING_BALANCE') {
      const declining = r4(bookBefore.times(2).dividedBy(t.lifeMonths));
      const straight = r4(remainingBase.dividedBy(t.lifeMonths - n + 1));
      amount = declining.gt(straight) ? declining : straight;
    } else {
      amount = r4(base.dividedBy(t.lifeMonths));
    }
    if (amount.gt(remainingBase)) amount = remainingBase;
    if (amount.isNegative()) amount = ZERO;
    accumulated = accumulated.plus(amount);
    rows.push({ n, ...monthAt(t.purchaseDate, n - 1), amount, accumulated, bookValue: t.cost.minus(accumulated) });
  }
  return rows;
}

/** The schedule row for a `YYYY-MM` period, or null when the asset is not (or no longer) depreciating then. */
export function scheduleRowFor(t: AssetTerms, period: string): ScheduleRow | null {
  const start = t.purchaseDate.slice(0, 7);
  const idx = (Number(period.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + (Number(period.slice(5, 7)) - Number(start.slice(5, 7)));
  if (idx < 0 || idx >= t.lifeMonths) return null;
  return buildSchedule(t)[idx] ?? null;
}

export const termsOf = (a: { purchaseDate: Date; purchaseCost: unknown; salvageValue: unknown; usefulLifeMonths: number; depreciationMethod: string }): AssetTerms => ({
  purchaseDate: a.purchaseDate.toISOString().slice(0, 10),
  cost: D(a.purchaseCost as string),
  salvage: D(a.salvageValue as string),
  lifeMonths: a.usefulLifeMonths,
  method: a.depreciationMethod as DepreciationMethod,
});
