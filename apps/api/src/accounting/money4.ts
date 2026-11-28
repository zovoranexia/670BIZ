import { D } from '../common/money.js';

/** Returns a shallow copy of `row` with the given Decimal fields rendered as exact 4-dp strings ("250.5000"). */
export function fix4<T extends object, K extends keyof T>(row: T, fields: readonly K[]): T {
  const out = { ...row } as Record<string, unknown>;
  for (const f of fields) {
    const v = (row as Record<string, unknown>)[f as string];
    if (v !== null && v !== undefined) out[f as string] = D(v as string).toFixed(4);
  }
  return out as T;
}

/** Interactive-transaction options for postings that may queue behind an idempotency lock. */
export const POST_TX = { maxWait: 15_000, timeout: 30_000 } as const;
