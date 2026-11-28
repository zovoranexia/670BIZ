'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { cn } from '@/lib/utils';
import { EmptyState, ErrorState, Skeleton } from './states';
import type { Paged } from './use-api';

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  align?: 'left' | 'right' | 'center';
  /** Server-sortable: header becomes a button that calls `onSort(key)`. */
  sortable?: boolean;
  className?: string;
  /** Hide below the sm/md breakpoint to keep dense tables usable on phones. */
  hideBelow?: 'sm' | 'md' | 'lg';
}

const HIDE = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell', lg: 'hidden lg:table-cell' } as const;
const ALIGN = { left: 'text-left', right: 'text-right', center: 'text-center' } as const;

export interface DataTableProps<T> {
  columns: Column<T>[];
  data: Paged<T> | undefined;
  loading?: boolean;
  fetching?: boolean;
  error?: unknown;
  onRetry?: () => void;
  rowKey: (row: T) => string;
  /** Whole-row navigation (an app path). Keep a real link in the first column for keyboard users. */
  rowHref?: (row: T) => string | null;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  sort?: { key: string; dir: 'asc' | 'desc' } | null;
  onSort?: (key: string) => void;
  search?: string;
  onSearch?: (value: string) => void;
  searchPlaceholder?: string;
  /** Filters and primary actions rendered beside the search box. */
  toolbar?: React.ReactNode;
  emptyTitle?: string;
  emptyBody?: React.ReactNode;
  emptyAction?: React.ReactNode;
  caption: string;
}

/**
 * Dense, accessible server-paginated table: skeleton rows while loading, translated empty/error
 * states, sortable headers (aria-sort), pagination with page-size picker. Data comes from `useList`.
 */
export function DataTable<T>(p: DataTableProps<T>) {
  const t = useTranslations('bo.common.table');
  const router = useRouter();
  const rows = p.data?.items ?? [];
  const meta = p.data?.meta;
  const showSkeleton = p.loading && !p.data;
  const hasFilter = !!p.search;

  // After the last row of the last page is deleted the requested page no longer exists: the API answers an
  // empty page with total > 0. Step back to the last real page instead of showing "no records" over a non-empty list.
  const { onPage } = p;
  const outOfRange = !!meta && meta.total > 0 && meta.page > meta.totalPages;
  const lastPage = meta?.totalPages ?? 1;
  useEffect(() => {
    if (outOfRange) onPage(lastPage);
  }, [outOfRange, lastPage, onPage]);

  return (
    <div className="space-y-3">
      {p.onSearch || p.toolbar ? (
        <div className="flex flex-wrap items-center gap-2">
          {p.onSearch ? (
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                type="search"
                value={p.search ?? ''}
                onChange={(e) => p.onSearch!(e.target.value)}
                placeholder={p.searchPlaceholder ?? t('searchPlaceholder')}
                aria-label={p.searchPlaceholder ?? t('searchPlaceholder')}
                className="h-9 pl-9"
              />
            </div>
          ) : null}
          {p.toolbar}
        </div>
      ) : null}

      {p.error && !p.data ? (
        <ErrorState error={p.error} onRetry={p.onRetry} />
      ) : (
        <div className={cn('overflow-hidden rounded-xl border border-border bg-surface shadow-sm transition-opacity', p.fetching && !showSkeleton ? 'opacity-70' : '')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] border-collapse text-sm">
              <caption className="sr-only">{p.caption}</caption>
              <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  {p.columns.map((c) => {
                    const sorted = p.sort?.key === c.key ? p.sort.dir : null;
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
                        className={cn('px-3 py-2.5 font-semibold', ALIGN[c.align ?? 'left'], c.hideBelow ? HIDE[c.hideBelow] : '', c.className)}
                      >
                        {c.sortable && p.onSort ? (
                          <button type="button" onClick={() => p.onSort!(c.key)} className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-foreground">
                            {c.header}
                            {sorted === 'asc' ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : sorted === 'desc' ? <ArrowDown className="h-3 w-3" aria-hidden="true" /> : null}
                          </button>
                        ) : (
                          c.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {showSkeleton
                  ? Array.from({ length: 6 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        {p.columns.map((c) => (
                          <td key={c.key} className={cn('px-3 py-3', c.hideBelow ? HIDE[c.hideBelow] : '')}>
                            <Skeleton className="h-4 w-full max-w-[10rem]" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((row) => {
                      const href = p.rowHref?.(row);
                      return (
                        <tr key={p.rowKey(row)} className={cn('transition-colors hover:bg-surface-sunken/60', href ? 'cursor-pointer' : '')} onClick={href ? () => router.push(href) : undefined}>
                          {p.columns.map((c) => (
                            <td key={c.key} className={cn('px-3 py-2.5 align-middle', ALIGN[c.align ?? 'left'], c.hideBelow ? HIDE[c.hideBelow] : '', c.className)}>
                              {c.cell(row)}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
          {!showSkeleton && rows.length === 0 && !outOfRange ? (
            <div className="p-4">
              <EmptyState title={hasFilter ? t('noResults') : (p.emptyTitle ?? t('empty'))} action={hasFilter ? undefined : p.emptyAction}>
                {hasFilter ? null : p.emptyBody}
              </EmptyState>
            </div>
          ) : null}
          {meta && meta.total > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
              <span className="tabular">{t('showing', { from: (meta.page - 1) * meta.pageSize + 1, to: Math.min(meta.page * meta.pageSize, meta.total), total: meta.total })}</span>
              <div className="flex items-center gap-2">
                {p.onPageSize ? (
                  <label className="flex items-center gap-1.5">
                    <span className="sr-only sm:not-sr-only">{t('rowsPerPage')}</span>
                    <select
                      value={meta.pageSize}
                      onChange={(e) => p.onPageSize!(Number(e.target.value))}
                      className="h-8 rounded-md border border-border-strong bg-surface px-1.5 text-xs text-foreground"
                    >
                      {[10, 25, 50, 100].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <span className="tabular hidden sm:inline">{t('page', { page: meta.page, pages: meta.totalPages })}</span>
                <Button variant="outline" size="sm" className="h-8 px-2" disabled={meta.page <= 1} onClick={() => p.onPage(meta.page - 1)} aria-label={t('previous')}>
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button variant="outline" size="sm" className="h-8 px-2" disabled={meta.page >= meta.totalPages} onClick={() => p.onPage(meta.page + 1)} aria-label={t('next')}>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** A link styled for table first-columns (the keyboard-accessible target for row navigation). */
export function RowLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <Link href={href} className={cn('font-semibold text-foreground hover:text-brand-primary hover:underline', className)} onClick={(e) => e.stopPropagation()}>
      {children}
    </Link>
  );
}
