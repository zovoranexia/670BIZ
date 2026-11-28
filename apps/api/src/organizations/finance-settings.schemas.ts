import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

const nullableStr = (max: number) => z.string().trim().max(max).nullable().optional();
const decimal = (maxDp: number) => z.union([z.string(), z.number()]).transform(String).pipe(z.string().trim().regex(new RegExp(`^\\d+(\\.\\d{1,${maxDp}})?$`), `Use a non-negative number with up to ${maxDp} decimals`));
const currencyCode = z.string().trim().length(3).transform((s) => s.toUpperCase());

// ------------------------------------------------------------------ tax rates
// No .default() anywhere in a schema that is later .partial()'d (Zod 4 re-applies defaults on patch).
const taxFields = {
  name: z.string().trim().min(1).max(80),
  code: nullableStr(30),
  ratePercent: decimal(4).refine((v) => Number(v) <= 100, 'Max 100'),
  isCompound: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  accountId: z.string().min(1).max(40).nullable().optional(),
};
export const taxRateCreate = z.object(taxFields);
export const taxRatePatch = z.object(taxFields).partial();

// ------------------------------------------------------------------ exchange rates
export const exchangeRateCreate = z.object({
  fromCode: currencyCode,
  toCode: currencyCode,
  rate: decimal(8).refine((v) => Number(v) > 0, 'Must be greater than zero'),
  effectiveDate: dateString,
  source: z.string().trim().min(1).max(40).optional(),
});
export const exchangeRateQuery = pageQuery.extend({ fromCode: currencyCode.optional(), toCode: currencyCode.optional() });

// ------------------------------------------------------------------ numbering
export const numberingParams = z.object({ key: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Use UPPER_SNAKE_CASE') });
/** Becomes part of document numbers, which are used in file names and Content-Disposition headers: no control characters, quotes or backslashes. */
const numberAffix = z.string().trim().max(20).regex(/^[^\u0000-\u001f\u007f"\\]*$/, 'Control characters, quotes and backslashes are not allowed');
export const numberingPatch = z.object({
  prefix: numberAffix.optional(),
  suffix: numberAffix.optional(),
  padding: z.number().int().min(1).max(12).optional(),
  resetPeriod: z.enum(['NEVER', 'YEARLY', 'MONTHLY']).optional(),
  /** May only move forward: lowering it could re-issue a number that already exists. */
  nextNumber: z.number().int().min(1).max(2_000_000_000).optional(),
});
