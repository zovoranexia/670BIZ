import { Prisma } from '@prisma/client';
import { conflict } from '../common/errors.js';
import { D, type Dec } from '../common/money.js';

/** Integer cents (from the shared estimator) -> exact decimal currency units. */
export const centsToDec = (cents: number): Dec => D(cents).dividedBy(100);
/** Decimal currency units -> integer cents (half-up). */
export const decToCents = (v: Prisma.Decimal.Value): number => D(v).times(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
export const money2 = (v: Prisma.Decimal.Value): string => D(v).toFixed(2);

/** Prisma returns BigInt for sizes; JSON cannot carry them. Converts to numbers (file sizes < 2^53). */
export const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x))) as T;

export const isUniqueViolation = (e: unknown): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Maps a unique-constraint violation to a 409 with a stable code; rethrows everything else. */
export function rethrowUnique(e: unknown, code: string, message: string): never {
  if (isUniqueViolation(e)) throw conflict(code, message);
  throw e;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Canonical host for domain binding: lowercase, scheme / credentials / port / path / query /
 * trailing dot removed. Returns null when the result is not a valid DNS hostname
 * (IP addresses and single-label names other than `localhost` are rejected).
 */
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s || s.length > 400) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#\\]/, 1)[0] ?? '';
  const at = s.lastIndexOf('@');
  if (at >= 0) s = s.slice(at + 1);
  s = s.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
  if (!s || s.length > 253) return null;
  const labels = s.split('.');
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (labels.length === 1) return s === 'localhost' ? s : null;
  return TLD.test(labels[labels.length - 1]!) ? s : null;
}

/** Structured checkout context kept (as JSON) in LicenseOrder.customerNotes. */
export interface OrderMeta {
  company?: string;
  contactName?: string;
  phone?: string;
  country?: string;
  taxId?: string;
  domain?: string;
  paymentMethod?: string;
  locale?: string;
  userCount?: number;
  notes?: string;
}
export const encodeMeta = (m: OrderMeta): string => JSON.stringify(m);
export function parseMeta(raw: string | null | undefined): OrderMeta {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as OrderMeta) : { notes: raw };
  } catch {
    return { notes: raw };
  }
}

