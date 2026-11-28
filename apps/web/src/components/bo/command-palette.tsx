'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { CornerDownLeft, Search } from 'lucide-react';
import { useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useVisibleNav } from './access';

export interface SearchHit {
  kind: string;
  id: string;
  title: string;
  subtitle?: string | null;
  /** App path such as /app/sales/invoices/<id>. */
  href: string;
}

interface Entry {
  id: string;
  label: string;
  hint?: string;
  href: string;
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * Ctrl/Cmd+K palette: instant navigation over every page the user may open, plus record
 * search (`GET /api/search`, server-filtered to the user's permissions) once 2+ characters are typed.
 * Keyboard: arrows move, Enter opens, Esc closes. Implemented on the Radix dialog (focus trap, aria).
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('bo.common');
  const router = useRouter();
  const groups = useVisibleNav();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const q = query.trim();
  const debounced = useDebounced(q, 200);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  const pages = useMemo<Entry[]>(() => {
    const needle = q.toLowerCase();
    const all: Entry[] = groups.flatMap((g) =>
      g.items.map((i) => ({
        id: `nav:${i.key}`,
        label: t(`nav.items.${i.key}` as 'nav.items.dashboard'),
        hint: t(`nav.groups.${g.group}` as 'nav.groups.sales'),
        href: i.href,
        icon: i.icon,
        haystack: [t(`nav.items.${i.key}` as 'nav.items.dashboard'), i.key, ...(i.keywords ?? [])].join(' ').toLowerCase(),
      })),
    ) as (Entry & { haystack: string })[];
    if (!needle) return all.slice(0, 12);
    return (all as (Entry & { haystack: string })[]).filter((e) => e.haystack.includes(needle)).slice(0, 8);
  }, [groups, q, t]);

  const search = useQuery({
    queryKey: ['bo', 'search', debounced],
    queryFn: ({ signal }) => api<{ items: SearchHit[] }>(`/search?q=${encodeURIComponent(debounced)}`, { signal }),
    enabled: open && debounced.length >= 2,
    staleTime: 30_000,
    retry: false,
  });
  const records: Entry[] = useMemo(
    () => (debounced.length >= 2 && search.data ? search.data.items.map((h) => ({ id: `rec:${h.kind}:${h.id}`, label: h.title, hint: h.subtitle ?? h.kind, href: h.href })) : []),
    [debounced, search.data],
  );

  const entries = useMemo(() => [...pages, ...records], [pages, records]);
  useEffect(() => setActive(0), [q, records.length]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (e: Entry | undefined) => {
    if (!e) return;
    onOpenChange(false);
    router.push(e.href);
  };

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      setActive((a) => Math.min(a + 1, Math.max(entries.length - 1, 0)));
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      go(entries[active]);
    }
  };

  const searching = debounced.length >= 2 && search.isFetching;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          className="fixed left-1/2 top-[12vh] z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-surface-raised shadow-lg focus-visible:outline-none"
        >
          <Dialog.Title className="sr-only">{t('palette.title')}</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-border px-4">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('palette.placeholder')}
              aria-label={t('palette.placeholder')}
              role="combobox"
              aria-expanded="true"
              aria-controls="bo-palette-list"
              aria-activedescendant={entries[active] ? `bo-palette-${active}` : undefined}
              className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground sm:block">Esc</kbd>
          </div>
          <ul id="bo-palette-list" ref={listRef} role="listbox" className="max-h-[50vh] overflow-y-auto p-2">
            {entries.length === 0 ? (
              <li role="presentation" className="px-3 py-8 text-center text-sm text-muted-foreground">
                {searching ? t('palette.searching') : t('palette.noResults')}
              </li>
            ) : null}
            {entries.map((e, i) => {
              const Icon = e.icon;
              const isRecord = e.id.startsWith('rec:');
              const first = i === 0 || (isRecord && !entries[i - 1]!.id.startsWith('rec:'));
              return (
                <li key={e.id} role="presentation">
                  {first ? (
                    <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{isRecord ? t('palette.results') : t('palette.navigate')}</p>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    id={`bo-palette-${i}`}
                    data-index={i}
                    aria-selected={i === active}
                    onMouseMove={() => setActive(i)}
                    onClick={() => go(e)}
                    className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm', i === active ? 'bg-surface-sunken' : '')}
                  >
                    {Icon ? <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                    <span className="min-w-0 flex-1 truncate font-medium">{e.label}</span>
                    {e.hint ? <span className="shrink-0 truncate text-xs text-muted-foreground">{e.hint}</span> : null}
                    {i === active ? <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                  </button>
                </li>
              );
            })}
            {q.length > 0 && q.length < 2 ? <li role="presentation" className="px-3 py-2 text-xs text-muted-foreground">{t('palette.hint')}</li> : null}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
