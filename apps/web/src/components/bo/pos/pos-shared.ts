import { SCALE, parseScaled, previewLine, previewTotals, scaledOrZero, scaledToString } from '../sales/money';

/** Shapes returned by the /pos API (money values are 4-decimal strings). */
export interface Register {
  id: string;
  name: string;
  code: string;
  warehouseId: string | null;
  defaultBankAccountId: string | null;
  receiptHeader: string | null;
  receiptFooter: string | null;
  isActive: boolean;
  warehouse: { id: string; name: string } | null;
  defaultBankAccount: { id: string; name: string; type: string } | null;
  openSession: { id: string; openedAt: string; openedByName: string | null; openingCash: string } | null;
}

export interface Session {
  id: string;
  status: 'OPEN' | 'CLOSED';
  register: { id: string; name: string; code: string };
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  notes: string | null;
  sales: { count: number; subtotal: string; discounts: string; tax: string; total: string };
  tenders: { method: string; count: number; received: string; refunded: string; net: string }[];
  refunds: string;
  netCollected: string;
  cash: { openingCash: string; cashSales: string; cashRefunds: string; cashIn: string; cashOut: string; expectedCash: string; countedCash: string | null; variance: string | null };
  movements: { id: string; type: 'IN' | 'OUT'; amount: string; reason: string; at: string; byName: string | null }[];
}

export interface CatalogProduct {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  type: string;
  unit: string;
  salePrice: string;
  taxPercent: string;
  categoryId: string | null;
  trackInventory: boolean;
  stock: string | null;
  imageUrl: string | null;
}

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
}

export interface CartLine {
  key: string;
  productId: string;
  name: string;
  sku: string;
  unit: string;
  unitPrice: string;
  taxPercent: string;
  quantity: string;
  discountPercent: string;
  trackInventory: boolean;
  stock: string | null;
}

export interface Cart {
  lines: CartLine[];
  discountPercent: string;
  customer: { id: string; name: string } | null;
}

export const TENDER_METHODS = ['CASH', 'CARD', 'LOCAL_QR', 'E_WALLET', 'BANK_TRANSFER', 'OTHER'] as const;
export type TenderMethod = (typeof TENDER_METHODS)[number];

export const emptyCart = (): Cart => ({ lines: [], discountPercent: '0', customer: null });

let seq = 0;
export const nextKey = () => `c${Date.now().toString(36)}${++seq}`;
/** One idempotency key per sale attempt: a retry or double click can never charge twice. */
export const newSaleKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? `pos-${crypto.randomUUID()}` : `pos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/** Combined percentage of a line discount and a whole-cart discount (server rule: 100 - (100-a)(100-b)/100, half-up at 4 dp). */
export function effectiveDiscount(line: string, cart: string): string {
  const a = scaledOrZero(line);
  const b = scaledOrZero(cart);
  const hundred = 100n * SCALE;
  const n = (hundred - a) * (hundred - b);
  const kept = (n * 2n + hundred) / (2n * hundred);
  return scaledToString(hundred - kept);
}

/** Preview of the totals (mirrors the server; the receipt always shows the server's numbers). */
export function cartTotals(cart: Cart) {
  const per = cart.lines.map((l) => previewLine({ quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: effectiveDiscount(l.discountPercent || '0', cart.discountPercent || '0'), taxPercent: l.taxPercent }));
  return { per, totals: previewTotals(per) };
}

export const trim4 = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/** a + b for non-negative 4-dp decimal strings. */
export const addStr = (a: string, b: string) => scaledToString(scaledOrZero(a) + scaledOrZero(b));
export const isValidAmount = (v: string) => parseScaled(v) !== null;

/** Quick-cash buttons: the exact amount, then the next round notes that cover it. */
export function quickCash(due: bigint): string[] {
  if (due <= 0n) return [];
  const out = new Set<string>([scaledToString(due)]);
  for (const note of [1n, 5n, 10n, 20n, 50n, 100n]) {
    const unit = note * SCALE;
    const up = ((due + unit - 1n) / unit) * unit;
    out.add(scaledToString(up));
  }
  return [...out].slice(0, 5);
}
