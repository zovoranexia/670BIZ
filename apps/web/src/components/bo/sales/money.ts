/**
 * Display-side money arithmetic for the live totals preview of document editors.
 *
 * Amounts are BigInt scaled by 10^4 (the API's 4-decimal precision) and rounded half-up exactly like the
 * server (`computeLine` / `computeTotals` in apps/api/src/common/money.ts). The server's computed totals are
 * always the truth; this only mirrors them while the user types. No floating point is involved.
 */
export const SCALE = 10_000n;

/** Parses "12", "12.5", "12.3456" (max 4 decimals, non-negative). Returns null when not a valid amount. */
export function parseScaled(input: string | number | null | undefined): bigint | null {
  const s = String(input ?? '').trim();
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1]!) * SCALE + BigInt((m[2] ?? '').padEnd(4, '0') || '0');
}

/** Same as parseScaled but invalid/empty input counts as zero (used for previews). */
export const scaledOrZero = (v: string | number | null | undefined): bigint => parseScaled(v) ?? 0n;

/** Scaled bigint to a plain decimal string with 4 decimals ("12.5000"), safe to hand to formatMoney or the API. */
export function scaledToString(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / SCALE;
  const frac = (a % SCALE).toString().padStart(4, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** (a x b) / SCALE rounded half-up. */
const mulScaled = (a: bigint, b: bigint): bigint => (a * b * 2n + SCALE) / (2n * SCALE);
/** a x percent / 100 rounded half-up, `pct` scaled by SCALE. */
const pctOf = (a: bigint, pct: bigint): bigint => (a * pct * 2n + 100n * SCALE) / (200n * SCALE);

export interface PreviewLineInput {
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  taxPercent: string;
}
export interface PreviewLine {
  gross: bigint;
  discount: bigint;
  net: bigint;
  tax: bigint;
  total: bigint;
}

export function previewLine(l: PreviewLineInput): PreviewLine {
  const gross = mulScaled(scaledOrZero(l.quantity), scaledOrZero(l.unitPrice));
  const discount = pctOf(gross, scaledOrZero(l.discountPercent));
  const net = gross - discount;
  const tax = pctOf(net, scaledOrZero(l.taxPercent));
  return { gross, discount, net, tax, total: net + tax };
}

export function previewTotals(lines: PreviewLine[], shipping: string | number = '0') {
  let subtotal = 0n;
  let discount = 0n;
  let tax = 0n;
  for (const l of lines) {
    subtotal += l.gross;
    discount += l.discount;
    tax += l.tax;
  }
  const ship = scaledOrZero(shipping);
  return { subtotal, discount, tax, shipping: ship, total: subtotal - discount + tax + ship };
}

/** Adds decimal strings exactly (used to total tax per rate on detail screens). */
export function sumStrings(values: (string | number)[]): string {
  return scaledToString(values.reduce<bigint>((s, v) => s + scaledOrZero(v), 0n));
}

/** True when a decimal string is strictly greater than another (both non-negative). */
export const gtStr = (a: string | number, b: string | number) => scaledOrZero(a) > scaledOrZero(b);
export const isPositiveStr = (a: string | number) => scaledOrZero(a) > 0n;
export const minStr = (a: string | number, b: string | number) => (scaledOrZero(a) <= scaledOrZero(b) ? scaledToString(scaledOrZero(a)) : scaledToString(scaledOrZero(b)));
