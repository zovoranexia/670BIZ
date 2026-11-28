'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, X } from 'lucide-react';
import { StatusBadge, boKey, useResource } from '@/components/bo';
import { Input } from '@/components/ui/form';
import { ApiError, api, getAccessToken } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import { gtStr } from './money';

// ---------------------------------------------------------------------------------------------- types
export interface TaxRateOpt {
  id: string;
  name: string;
  ratePercent: string;
  isDefault: boolean;
}
export interface BankAccountOpt {
  id: string;
  name: string;
  type: string;
  isDefault: boolean;
  currencyCode: string;
}
export interface SalesOptions {
  currencyCode: string;
  defaultPaymentTermsDays: number;
  terms: string | null;
  footer: string | null;
  taxRates: TaxRateOpt[];
  bankAccounts: BankAccountOpt[];
}
export interface ContactLite {
  id: string;
  name: string;
  email?: string | null;
  code?: string | null;
  paymentTermsDays?: number | null;
  currencyCode?: string | null;
}
export interface ProductLite {
  id: string;
  name: string;
  sku?: string;
  salePrice?: string | number;
  taxRateId?: string | null;
  unit?: string | null;
}

/** Query-key resources refreshed after any sales mutation (documents reference each other: payments, credits, stats). */
export const SALES_RESOURCES = ['invoices', 'sales-stats', 'payments', 'credit-notes', 'quotes', 'recurring'];

export const INVOICE_STATUSES =['DRAFT', 'SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID'] as const;
export const OPEN_INVOICE_STATUSES = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as const;
export const QUOTE_STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CONVERTED'] as const;
export const CREDIT_STATUSES = ['DRAFT', 'ISSUED', 'PARTIALLY_APPLIED', 'APPLIED', 'VOID'] as const;
export const RECURRING_STATUSES = ['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'] as const;
export const PAYMENT_STATUSES = ['PENDING', 'COMPLETED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOID'] as const;
/** Methods staff can record by hand (gateway methods arrive through pay links and webhooks). */
export const MANUAL_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'OTHER'] as const;
export const ALL_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD', 'STRIPE', 'PAYPAL', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'CREDIT_NOTE', 'OTHER'] as const;
export const FREQUENCIES = ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUALLY', 'YEARLY'] as const;

export interface DocLine {
  id?: string;
  position?: number;
  productId?: string | null;
  description: string;
  quantity: string;
  unit?: string | null;
  unitPrice: string;
  discountPercent: string;
  taxRateId?: string | null;
  taxPercent: string;
  lineSubtotal?: string;
  lineDiscount?: string;
  lineTax?: string;
  lineTotal: string;
}

export interface InvoiceRow {
  id: string;
  number: string;
  status: string;
  source?: string;
  issueDate: string;
  dueDate: string;
  currencyCode: string;
  total: string;
  balanceDue: string;
  amountPaid?: string;
  reference?: string | null;
  contact: { id: string; name: string };
}

// ---------------------------------------------------------------------------------------------- hooks and small helpers
export function useSalesOptions() {
  return useResource<SalesOptions>('sales-options', '/sales/options');
}

/** Locale-aware money and date formatting (display only). */
export function useFmt() {
  const locale = useLocale();
  return useMemo(
    () => ({
      money: (v: string | number | null | undefined, currency: string) => (v === null || v === undefined || v === '' ? '' : formatMoney(v, currency)),
      date: (v: string | Date | null | undefined) => (v ? formatDate(v, locale, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : ''),
      dateTime: (v: string | Date | null | undefined) => (v ? formatDate(v, locale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''),
    }),
    [locale],
  );
}

export const todayStr = () => new Date().toISOString().slice(0, 10);
/** YYYY-MM-DD plus whole days (calendar arithmetic in UTC, no money involved). */
export function addDaysStr(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const dateOnly = (v: string | null | undefined) => (v ? v.slice(0, 10) : '');

/** Past its due date and still owing money (the dunning job flips the stored status later; the UI does not wait for it). */
export function isOverdue(inv: { status: string; dueDate: string; balanceDue: string }): boolean {
  if (inv.status === 'OVERDUE') return true;
  return (OPEN_INVOICE_STATUSES as readonly string[]).includes(inv.status) && dateOnly(inv.dueDate) < todayStr() && gtStr(inv.balanceDue, '0');
}

export const isPayable = (status: string) => (OPEN_INVOICE_STATUSES as readonly string[]).includes(status);

/** Fresh key per dialog open: a double click or retry can never record the same payment twice. */
export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);

/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

const TONE_OVERRIDE: Record<string, 'info' | 'success' | 'warning' | 'neutral'> = {
  ISSUED: 'info',
  APPLIED: 'success',
  PARTIALLY_APPLIED: 'warning',
  PAUSED: 'warning',
  REFUNDED: 'neutral',
  PARTIALLY_REFUNDED: 'warning',
};

/** Status chip with a translated text label (never colour alone). Pass `overdue` to show the derived overdue state. */
export function SalesStatus({ status, overdue }: { status: string; overdue?: boolean }) {
  const t = useTranslations('bo.sales');
  const s = overdue && status !== 'VOID' && status !== 'PAID' ? 'OVERDUE' : status;
  return <StatusBadge status={s} label={t(`status.${s}` as 'status.PAID')} tone={TONE_OVERRIDE[s]} />;
}

/** Authenticated download (PDF): the access token lives in memory only, so a plain link cannot be used. */
export async function downloadAuthenticated(path: string, filename: string) {
  const token = getAccessToken();
  const res = await fetch(`/api${path}`, { credentials: 'include', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`, res.statusText);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------------------------------------- async picker (combobox)
export interface AsyncPickerProps<T extends { id: string }> {
  id: string;
  value: T | null;
  onChange: (v: T | null) => void;
  /** Resource key part and query: results are cached per search text. */
  queryKey: string;
  fetcher: (q: string, signal?: AbortSignal) => Promise<T[]>;
  display: (v: T) => string;
  renderOption?: (v: T) => React.ReactNode;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  'aria-describedby'?: string;
  className?: string;
}

/** Accessible search-as-you-type picker (ARIA combobox/listbox, arrow keys + Enter + Esc). */
export function AsyncPicker<T extends { id: string }>(p: AsyncPickerProps<T>) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const listId = useId();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);

  const results = useQuery({
    queryKey: boKey('sales-picker', p.queryKey, q),
    queryFn: ({ signal }) => p.fetcher(q, signal),
    enabled: open && !p.disabled,
    staleTime: 30_000,
  });
  const items = results.data ?? [];
  useEffect(() => setActive(0), [q, results.data]);

  const choose = (v: T) => {
    p.onChange(v);
    setOpen(false);
    setText('');
  };
  const shown = open ? text : p.value ? p.display(p.value) : '';

  return (
    <div className={cn('relative', p.className)}>
      <div className="relative">
        <Input
          id={p.id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && items[active] ? `${listId}-${active}` : undefined}
          aria-invalid={p.invalid || undefined}
          aria-describedby={p['aria-describedby']}
          autoComplete="off"
          disabled={p.disabled}
          value={shown}
          placeholder={p.placeholder}
          className="pr-16"
          onFocus={() => {
            if (closeTimer.current) clearTimeout(closeTimer.current);
            setOpen(true);
            setText('');
          }}
          onBlur={() => {
            closeTimer.current = setTimeout(() => setOpen(false), 150);
          }}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((i) => Math.min(i + 1, Math.max(items.length - 1, 0)));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter' && open && items[active]) {
              e.preventDefault();
              choose(items[active]!);
            } else if (e.key === 'Escape' && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {p.value && !p.disabled ? (
            <button type="button" onClick={() => p.onChange(null)} aria-label={t('picker.clear')} className="rounded p-1 text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </div>
      </div>
      {open ? (
        <ul id={listId} role="listbox" aria-label={p.placeholder} className="absolute z-30 mt-1 max-h-60 w-full min-w-[14rem] overflow-auto rounded-lg border border-border bg-surface-raised py-1 shadow-lg">
          {results.isLoading ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">{tc('table.loading')}</li>
          ) : results.isError ? (
            <li className="px-3 py-2 text-sm text-danger">{t('picker.failed')}</li>
          ) : items.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('picker.empty')}</li>
          ) : (
            items.map((it, i) => (
              <li
                key={it.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={p.value?.id === it.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(it)}
                onMouseEnter={() => setActive(i)}
                className={cn('flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm', i === active ? 'bg-surface-sunken' : '')}
              >
                <span className="min-w-0 truncate">{p.renderOption ? p.renderOption(it) : p.display(it)}</span>
                {p.value?.id === it.id ? <Check className="h-4 w-4 shrink-0 text-brand-primary" aria-hidden="true" /> : null}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

const contactFetcher = async (q: string, signal?: AbortSignal): Promise<ContactLite[]> => {
  const sp = new URLSearchParams({ pageSize: '10', isCustomer: 'true' });
  if (q) sp.set('q', q);
  return (await api<{ items: ContactLite[] }>(`/crm/contacts?${sp}`, { signal })).items;
};

export function ContactPicker(p: Omit<AsyncPickerProps<ContactLite>, 'queryKey' | 'fetcher' | 'display' | 'renderOption'>) {
  return (
    <AsyncPicker<ContactLite>
      {...p}
      queryKey="contacts"
      fetcher={contactFetcher}
      display={(c) => c.name}
      renderOption={(c) => (
        <>
          {c.name}
          {c.email ? <span className="ml-2 text-xs text-muted-foreground">{c.email}</span> : null}
        </>
      )}
    />
  );
}

/** Loads one contact (name) for edit forms and filters where only an id is known. */
export function useContactLite(id: string | null | undefined) {
  return useQuery({
    queryKey: boKey('sales-picker', 'contact-one', id),
    queryFn: ({ signal }) => api<{ contact?: ContactLite } & Partial<ContactLite>>(`/crm/contacts/${id}`, { signal }).then((r) => (r.contact ?? r) as ContactLite),
    enabled: !!id,
    staleTime: 60_000,
  });
}

/** Does the inventory module expose a product catalogue to this user? Probed once; free-text lines otherwise. */
export function useProductsAvailable() {
  const q = useQuery({
    queryKey: boKey('sales-picker', 'products-probe'),
    queryFn: () => api<unknown>('/inventory/products?pageSize=1'),
    retry: false,
    staleTime: 10 * 60_000,
  });
  return q.isSuccess;
}

export const productFetcher = async (q: string, signal?: AbortSignal): Promise<ProductLite[]> => {
  const sp = new URLSearchParams({ pageSize: '10' });
  if (q) sp.set('q', q);
  const r = await api<{ items?: ProductLite[] } | ProductLite[]>(`/inventory/products?${sp}`, { signal });
  return Array.isArray(r) ? r : (r.items ?? []);
};
