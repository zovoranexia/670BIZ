'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { boKey, type Paged } from '@/components/bo';
import { Input } from '@/components/ui/form';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import type { Product } from './inventory-shared';

/**
 * Search-as-you-type product picker (ARIA combobox: arrows move, Enter selects, Esc closes).
 * `params` narrows the search (e.g. { tracked: 'true' } or { purchasable: 'true' }).
 */
export function ProductCombobox({
  id,
  value,
  onChange,
  params = {},
  ariaLabel,
  placeholder,
  disabled,
  invalid,
  className,
}: {
  id?: string;
  value: Product | null;
  onChange: (p: Product | null) => void;
  params?: Record<string, string>;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
}) {
  const t = useTranslations('bo.inventory.picker');
  const autoId = useId();
  const inputId = id ?? `pc-${autoId}`;
  const listId = `${inputId}-list`;
  const [text, setText] = useState(value ? `${value.sku} · ${value.name}` : '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [debounced, setDebounced] = useState('');
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (value) setText(`${value.sku} · ${value.name}`);
  }, [value?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = window.setTimeout(() => setDebounced(value && text === `${value.sku} · ${value.name}` ? '' : text.trim()), 250);
    return () => window.clearTimeout(h);
  }, [text, value]);

  const key = JSON.stringify(params);
  const q = useQuery({
    queryKey: boKey('products', 'combo', key, debounced),
    queryFn: () => api<Paged<Product>>(`/inventory/products?${new URLSearchParams({ ...params, q: debounced, pageSize: '12', status: 'active' }).toString()}`),
    enabled: open,
    staleTime: 15_000,
  });
  const items = q.data?.items ?? [];

  const choose = (p: Product) => {
    onChange(p);
    setText(`${p.sku} · ${p.name}`);
    setOpen(false);
  };

  return (
    <div ref={wrapper} className={cn('relative', className)}>
      <Input
        id={inputId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && items[active] ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder ?? t('placeholder')}
        value={text}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (value) onChange(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, Math.max(0, items.length - 1)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && items[active]) {
            e.preventDefault();
            choose(items[active]!);
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul id={listId} role="listbox" className="absolute z-[60] mt-1 max-h-60 w-full min-w-[16rem] overflow-auto rounded-lg border border-border bg-surface-raised py-1 text-sm shadow-lg">
          {q.isLoading ? (
            <li className="px-3 py-2 text-muted-foreground">{t('loading')}</li>
          ) : items.length === 0 ? (
            <li className="px-3 py-2 text-muted-foreground">{t('noResults')}</li>
          ) : (
            items.map((p, i) => (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(p);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn('cursor-pointer px-3 py-1.5', i === active ? 'bg-surface-sunken' : '')}
              >
                <span className="font-semibold">{p.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">{p.sku}</span>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
