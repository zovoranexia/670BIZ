import { z } from 'zod';

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(120).optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;

export const skipTake = (p: PageQuery) => ({ skip: (p.page - 1) * p.pageSize, take: p.pageSize });
export const paged = <T>(items: T[], total: number, p: PageQuery) => ({
  items,
  meta: { page: p.page, pageSize: p.pageSize, total, totalPages: Math.max(1, Math.ceil(total / p.pageSize)) },
});

/** YYYY-MM-DD calendar date (org-local), validated; stored in @db.Date columns. */
export const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'Invalid date');
export const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
export const todayStr = () => new Date().toISOString().slice(0, 10);

export const idParam = z.object({ id: z.string().min(1).max(40) });
