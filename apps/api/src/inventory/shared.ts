import { Prisma } from '@prisma/client';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';

/** Permission + module check usable inside services (guards only see the route's declared keys). */
export function allowed(ctx: AuthContext, key: PermissionKey): boolean {
  const mod = moduleOfPermission(key);
  return ctx.permissions.has(key) && (mod === 'CORE' || ctx.modules.has(mod));
}

/**
 * Deep-converts Prisma Decimals to exact decimal strings (at least 4 decimals) and Dates to ISO strings
 * left untouched (Express serialises them). Money never leaves the API as a JS number.
 */
export function out<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (v === null || v === undefined) return v;
    if (v instanceof Prisma.Decimal) return v.toFixed(Math.max(4, v.decimalPlaces()));
    if (Array.isArray(v)) return v.map(walk);
    if (v instanceof Date) return v;
    if (typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** `YYYY-MM-DD` of a @db.Date value. */
export const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export const id = z.string().min(1).max(40);
/** Non-negative decimal string with up to 4 decimals and at most 15 integer digits (the columns are Decimal(19,4)). */
export const amount = z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/, 'Use a non-negative number with up to 4 decimals');
export const positiveAmount = amount.refine((v) => Number(v) > 0, 'Must be greater than zero');
export const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** `sort=key:dir` query value, restricted to the keys a screen may sort on. */
export function parseSort<K extends string>(raw: string | undefined, allowed: readonly K[], fallback: Record<string, 'asc' | 'desc'>[]): Record<string, 'asc' | 'desc'>[] {
  if (!raw) return fallback;
  const [key, dir] = raw.split(':');
  if (!allowed.includes(key as K)) return fallback;
  return [{ [key!]: dir === 'desc' ? 'desc' : 'asc' }, ...fallback.filter((f) => !(key! in f))];
}
