'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { api } from '@/lib/http';
import { useToast } from './toast';
import { useErrorMessage } from './states';

/**
 * Query-key convention: ['bo', <resource>, ...]. Mutations invalidate by the ['bo', <resource>]
 * prefix, so every list/detail/summary for that resource refreshes together.
 */
export const boKey = (resource: string, ...rest: unknown[]): QueryKey => ['bo', resource, ...rest];

export interface Paged<T> {
  items: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export type ListParams = Record<string, string | number | boolean | null | undefined>;

export function toQuery(params: ListParams): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** Paginated list from a standard `{ items, meta }` endpoint; keeps the previous page visible while the next loads. */
export function useList<T>(resource: string, path: string, params: ListParams, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: boKey(resource, 'list', path, params),
    queryFn: ({ signal }) => api<Paged<T>>(`${path}${toQuery(params)}`, { signal }),
    placeholderData: keepPreviousData,
    enabled: opts.enabled ?? true,
  });
}

/** Single record or any non-paged read. */
export function useResource<T>(resource: string, path: string | null, extraKey: unknown[] = []) {
  return useQuery({
    queryKey: boKey(resource, 'one', path, ...extraKey),
    queryFn: ({ signal }) => api<T>(path as string, { signal }),
    enabled: path !== null,
  });
}

/**
 * Page/search/filter state for a list screen. Search is debounced and any filter or search
 * change returns to page 1; `params` is ready to hand to `useList`.
 */
export function useListState<F extends ListParams = ListParams>(initialFilters: F = {} as F, initialPageSize = 25) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [filters, setFiltersState] = useState<F>(initialFilters);
  const [sort, setSortState] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const setFilters = useCallback((patch: Partial<F>) => {
    setFiltersState((cur) => ({ ...cur, ...patch }));
    setPage(1);
  }, []);
  const setPageSize = useCallback((n: number) => {
    setPageSizeState(n);
    setPage(1);
  }, []);
  const toggleSort = useCallback((key: string) => {
    setSortState((cur) => (cur?.key === key ? (cur.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));
    setPage(1);
  }, []);

  const params = useMemo<ListParams>(
    () => ({ page, pageSize, q, ...filters, ...(sort ? { sort: `${sort.key}:${sort.dir}` } : {}) }),
    [page, pageSize, q, filters, sort],
  );
  return { page, setPage, pageSize, setPageSize, search, setSearch, q, filters, setFilters, sort, toggleSort, params };
}

/**
 * Mutation with consistent UX: success toast, error toast with a translated message, and
 * prefix invalidation of every `['bo', resource]` query.
 */
export function useApiMutation<TVars, TRes = unknown>(opts: {
  resource: string | string[];
  mutationFn: (vars: TVars) => Promise<TRes>;
  successMessage?: string | ((res: TRes, vars: TVars) => string);
  onSuccess?: (res: TRes, vars: TVars) => void;
  /** Skip the error toast when the caller renders the error inline (e.g. field errors in a form). */
  silentError?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const message = useErrorMessage();
  const resources = Array.isArray(opts.resource) ? opts.resource : [opts.resource];
  return useMutation<TRes, unknown, TVars>({
    mutationFn: opts.mutationFn,
    onSuccess: async (res, vars) => {
      await Promise.all(resources.map((r) => qc.invalidateQueries({ queryKey: ['bo', r] })));
      if (opts.successMessage) toast.success(typeof opts.successMessage === 'function' ? opts.successMessage(res, vars) : opts.successMessage);
      opts.onSuccess?.(res, vars);
    },
    onError: (e) => {
      if (!opts.silentError) toast.error(message(e));
    },
  });
}
