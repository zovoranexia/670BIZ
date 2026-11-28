import { Prisma } from '@prisma/client';

/**
 * Money is ALWAYS Prisma.Decimal (decimal.js). Never JS numbers. Stored with 4
 * decimals (Decimal(19,4)); every computed amount is rounded half-up to 4 dp.
 */
export type Dec = Prisma.Decimal;
export const D = (v: Prisma.Decimal.Value = 0): Dec => new Prisma.Decimal(v);
export const ZERO = D(0);
export const r4 = (v: Prisma.Decimal.Value): Dec => D(v).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
export const sum = (values: Iterable<Prisma.Decimal.Value>): Dec => {
  let t = ZERO;
  for (const v of values) t = t.plus(v);
  return t;
};

export interface LineInput {
  quantity: Prisma.Decimal.Value;
  unitPrice: Prisma.Decimal.Value;
  discountPercent?: Prisma.Decimal.Value;
  taxPercent?: Prisma.Decimal.Value;
}
export interface LineTotals {
  lineSubtotal: Dec;
  lineDiscount: Dec;
  lineTax: Dec;
  lineTotal: Dec;
  /** Net revenue of the line (subtotal - discount): what is posted to the revenue account. */
  net: Dec;
}

/** lineSubtotal = qty x price (pre-discount); tax is charged on the discounted net. */
export function computeLine(l: LineInput): LineTotals {
  const gross = r4(D(l.quantity).times(l.unitPrice));
  const discount = r4(gross.times(l.discountPercent ?? 0).dividedBy(100));
  const net = gross.minus(discount);
  const tax = r4(net.times(l.taxPercent ?? 0).dividedBy(100));
  return { lineSubtotal: gross, lineDiscount: discount, lineTax: tax, lineTotal: net.plus(tax), net };
}

export function computeTotals(lines: LineTotals[], extra: { shipping?: Prisma.Decimal.Value; rounding?: Prisma.Decimal.Value } = {}) {
  const subtotal = sum(lines.map((l) => l.lineSubtotal));
  const discountTotal = sum(lines.map((l) => l.lineDiscount));
  const taxTotal = sum(lines.map((l) => l.lineTax));
  const total = subtotal.minus(discountTotal).plus(taxTotal).plus(extra.shipping ?? 0).plus(extra.rounding ?? 0);
  return { subtotal, discountTotal, taxTotal, total };
}
