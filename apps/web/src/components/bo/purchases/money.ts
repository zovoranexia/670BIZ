/**
 * Display-side money arithmetic for the live totals preview of the PO / bill editors.
 * BigInt scaled by 10^4 (the API's precision), rounded half-up exactly like the server's `computeLine`.
 * The server's computed totals are the truth; this only mirrors them while typing. No floats involved.
 */
export const SCALE = 10_000n;

export function parseScaled(input: string | null | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(input ?? '').trim());
  if (!m) return null;
  return BigInt(m[1]!) * SCALE + BigInt((m[2] ?? '').padEnd(4, '0') || '0');
}
export const scaledOrZero = (v: string | null | undefined): bigint => parseScaled(v) ?? 0n;

export function scaledToString(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / SCALE}.${(a % SCALE).toString().padStart(4, '0')}`;
}

const mul = (a: bigint, b: bigint): bigint => (a * b * 2n + SCALE) / (2n * SCALE);
const pct = (a: bigint, p: bigint): bigint => (a * p * 2n + 100n * SCALE) / (200n * SCALE);

export interface LineAmounts {
  subtotal: bigint;
  tax: bigint;
  total: bigint;
}
export function previewLine(quantity: string, unitCost: string, taxPercent: string): LineAmounts {
  const subtotal = mul(scaledOrZero(quantity), scaledOrZero(unitCost));
  const tax = pct(subtotal, scaledOrZero(taxPercent));
  return { subtotal, tax, total: subtotal + tax };
}
export function previewTotals(lines: LineAmounts[]) {
  return lines.reduce((s, l) => ({ subtotal: s.subtotal + l.subtotal, tax: s.tax + l.tax, total: s.total + l.total }), { subtotal: 0n, tax: 0n, total: 0n });
}
