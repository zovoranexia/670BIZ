import { D, sum, ZERO, type Dec } from '../common/money.js';
import { countWeekdays, maxDate, minDate, r2 } from './hr-common.js';

export type ItemType = 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';

export interface CalcComponent {
  id: string;
  name: string;
  type: ItemType;
  calcMethod: 'FIXED' | 'PERCENT_OF_BASE' | 'PERCENT_OF_GROSS';
  /** Effective value: the employee's override when set, else the component value. */
  value: Dec;
  isTaxable: boolean;
  sortOrder: number;
}

export interface TaxBracket {
  upTo: string | null;
  rate: string;
}

export interface CalcInput {
  baseSalary: Dec;
  hireDate: string;
  terminationDate: string | null;
  periodStart: string;
  periodEnd: string;
  workDays: readonly number[];
  /** Approved unpaid-leave working days in the period (holidays excluded). */
  unpaidLeaveDays: Dec;
  components: CalcComponent[];
  incomeTax: { enabled: boolean; label: string; brackets: TaxBracket[] };
}

export interface CalcItem {
  componentId: string | null;
  type: ItemType;
  name: string;
  amount: Dec;
  isTaxable: boolean;
}

export interface CalcResult {
  items: CalcItem[];
  base: Dec;
  gross: Dec;
  deductions: Dec;
  employer: Dec;
  net: Dec;
  /** Paid days out of `periodDays` (after joining/leaving and unpaid leave). */
  paidDays: Dec;
  periodDays: number;
  taxableIncome: Dec;
  incomeTax: Dec;
}

/**
 * Progressive (marginal) tax over bracket slices: each slice of taxable pay between the previous limit and
 * `upTo` is taxed at that bracket's percentage. Exact decimal arithmetic, rounded half-up to the cent once.
 */
export function progressiveTax(taxable: Dec, brackets: TaxBracket[]): Dec {
  let tax = ZERO;
  let lower = ZERO;
  for (const b of brackets) {
    const upper = b.upTo === null ? null : D(b.upTo);
    const top = upper === null || taxable.lessThan(upper) ? taxable : upper;
    const slice = top.minus(lower);
    if (slice.greaterThan(0)) tax = tax.plus(slice.times(b.rate).dividedBy(100));
    if (upper === null || taxable.lessThanOrEqualTo(upper)) break;
    lower = upper;
  }
  return r2(tax);
}

/**
 * One employee's pay for one period. Pure and deterministic (Decimal math only).
 *
 * - Base pay is the employee's per-period salary, prorated by paid days: weekdays employed in the period minus
 *   approved unpaid-leave days, over all scheduled weekdays in the period (public holidays are paid days).
 * - FIXED earnings are prorated by the same factor; percentage components use the prorated base (earnings)
 *   or the prorated base / gross (deductions, employer contributions).
 * - Every line is rounded half-up to the cent, so every total is an exact sum of cents.
 * - Wage income tax comes from the configured bracket table, applied to taxable earnings.
 */
export function calculatePayslip(i: CalcInput): CalcResult {
  const periodDays = countWeekdays(i.periodStart, i.periodEnd, i.workDays);
  const from = maxDate(i.periodStart, i.hireDate);
  const to = i.terminationDate ? minDate(i.periodEnd, i.terminationDate) : i.periodEnd;
  const employedDays = from > to ? 0 : countWeekdays(from, to, i.workDays);
  let paid = D(employedDays).minus(i.unpaidLeaveDays);
  if (paid.lessThan(0)) paid = ZERO;
  const prorate = (amount: Dec) => (paid.equals(periodDays) ? r2(amount) : r2(amount.times(paid).dividedBy(periodDays || 1)));

  const items: CalcItem[] = [];
  const base = prorate(i.baseSalary);
  items.push({ componentId: null, type: 'EARNING', name: paid.equals(periodDays) ? 'Base salary' : `Base salary (${paid.toFixed(2)} of ${periodDays} days)`, amount: base, isTaxable: true });

  const byOrder = [...i.components].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  for (const c of byOrder.filter((x) => x.type === 'EARNING')) {
    const amount = c.calcMethod === 'FIXED' ? prorate(c.value) : r2(base.times(c.value).dividedBy(100));
    items.push({ componentId: c.id, type: 'EARNING', name: c.name, amount, isTaxable: c.isTaxable });
  }
  const gross = sum(items.map((x) => x.amount));

  const levy = (c: CalcComponent): Dec => (c.calcMethod === 'FIXED' ? r2(c.value) : r2((c.calcMethod === 'PERCENT_OF_GROSS' ? gross : base).times(c.value).dividedBy(100)));
  for (const c of byOrder.filter((x) => x.type === 'DEDUCTION')) items.push({ componentId: c.id, type: 'DEDUCTION', name: c.name, amount: levy(c), isTaxable: false });

  const taxableIncome = sum(items.filter((x) => x.type === 'EARNING' && x.isTaxable).map((x) => x.amount));
  let incomeTax = ZERO;
  if (i.incomeTax.enabled && i.incomeTax.brackets.length) {
    incomeTax = progressiveTax(taxableIncome, i.incomeTax.brackets);
    if (incomeTax.greaterThan(0)) items.push({ componentId: null, type: 'DEDUCTION', name: i.incomeTax.label.startsWith('SAMPLE') ? 'Wage income tax (SAMPLE rates)' : 'Wage income tax', amount: incomeTax, isTaxable: false });
  }

  for (const c of byOrder.filter((x) => x.type === 'EMPLOYER_CONTRIBUTION')) items.push({ componentId: c.id, type: 'EMPLOYER_CONTRIBUTION', name: c.name, amount: levy(c), isTaxable: false });

  const deductions = sum(items.filter((x) => x.type === 'DEDUCTION').map((x) => x.amount));
  const employer = sum(items.filter((x) => x.type === 'EMPLOYER_CONTRIBUTION').map((x) => x.amount));
  return { items, base, gross, deductions, employer, net: gross.minus(deductions), paidDays: paid, periodDays, taxableIncome, incomeTax };
}
