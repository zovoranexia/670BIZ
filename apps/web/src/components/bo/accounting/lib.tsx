'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { DEFAULT_TIMEZONE } from '@670biz/shared';
import { boKey, useErrorMessage, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { ApiError, api, getAccessToken, refreshSession } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';

// ------------------------------------------------------------------------------------------------ types
export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export const ACCOUNT_TYPES: AccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];
export const ACCOUNT_SUBTYPES = [
  'CASH', 'BANK', 'ACCOUNTS_RECEIVABLE', 'INVENTORY', 'CURRENT_ASSET', 'FIXED_ASSET', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'ACCOUNTS_PAYABLE', 'CREDIT_CARD',
  'TAX_PAYABLE', 'PAYROLL_LIABILITY', 'CURRENT_LIABILITY', 'LONG_TERM_LIABILITY', 'OWNER_EQUITY', 'RETAINED_EARNINGS', 'SALES', 'OTHER_INCOME', 'COST_OF_GOODS_SOLD',
  'OPERATING_EXPENSE', 'PAYROLL_EXPENSE', 'DEPRECIATION_EXPENSE', 'OTHER_EXPENSE',
] as const;
export const JOURNAL_SOURCES = ['MANUAL', 'OPENING_BALANCE', 'INVOICE', 'CREDIT_NOTE', 'PAYMENT', 'BILL', 'TRANSACTION', 'TRANSFER', 'POS', 'STOCK', 'PAYROLL', 'EXPENSE_CLAIM', 'ASSET_DEPRECIATION', 'ASSET_DISPOSAL', 'REVERSAL', 'SYSTEM'] as const;

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  systemKey: string | null;
  parentId: string | null;
  description: string | null;
  isPostable: boolean;
  isSystem: boolean;
  isActive: boolean;
}

export interface BankAccountRow {
  id: string;
  accountId: string;
  name: string;
  type: 'BANK' | 'CASH' | 'MOBILE_WALLET' | 'CARD';
  bankName: string | null;
  accountNumber: string | null;
  currencyCode: string;
  openingBalance: string;
  openingBalanceDate: string | null;
  isActive: boolean;
  notes: string | null;
  balance: string;
  account?: { code: string; name: string };
}

// ------------------------------------------------------------------------------------------------ exact money for previews
const SCALE = 4;
/** "12.5" -> 125000n (4 decimals). Invalid input -> 0n. Used only for live previews and roll-ups; the server owns the truth. */
export function toUnits(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const s = String(value).trim();
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return 0n;
  const frac = (m[3] ?? '').slice(0, SCALE).padEnd(SCALE, '0');
  const n = BigInt(`${m[2] || '0'}${frac}`);
  return m[1] === '-' ? -n : n;
}
export function fromUnits(u: bigint): string {
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const s = abs.toString().padStart(SCALE + 1, '0');
  return `${neg ? '-' : ''}${s.slice(0, -SCALE)}.${s.slice(-SCALE)}`;
}
export const isAmount = (v: string) => /^\d+(\.\d{1,4})?$/.test(v.trim());
export const isPositiveAmount = (v: string) => isAmount(v) && toUnits(v) > 0n;

// ------------------------------------------------------------------------------------------------ dates
export const orgToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE }).format(new Date());
const pad = (n: number) => String(n).padStart(2, '0');
export const monthOf = (d: string) => d.slice(0, 7);
export function addMonthsToYm(ym: string, delta: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - 1 + delta;
  return `${y + Math.floor(m / 12)}-${pad((((m % 12) + 12) % 12) + 1)}`;
}
export const lastDayOf = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
export const monthRange = (ym: string) => ({ from: `${ym}-01`, to: `${ym}-${pad(lastDayOf(ym))}` });

export type DatePreset = 'thisMonth' | 'lastMonth' | 'thisQuarter' | 'fiscalYtd' | 'custom';
export const DATE_PRESETS: DatePreset[] = ['thisMonth', 'lastMonth', 'thisQuarter', 'fiscalYtd', 'custom'];
export function presetRange(preset: Exclude<DatePreset, 'custom'>, fiscalStartMonth: number, today = orgToday()): { from: string; to: string } {
  const ym = monthOf(today);
  if (preset === 'thisMonth') return { from: `${ym}-01`, to: today };
  if (preset === 'lastMonth') return monthRange(addMonthsToYm(ym, -1));
  if (preset === 'thisQuarter') {
    const m = Number(ym.slice(5, 7));
    const startM = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: `${ym.slice(0, 4)}-${pad(startM)}-01`, to: today };
  }
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const fyYear = m >= fiscalStartMonth ? y : y - 1;
  return { from: `${fyYear}-${pad(fiscalStartMonth)}-01`, to: today };
}

// ------------------------------------------------------------------------------------------------ org context + formatting
interface OrgBits {
  baseCurrencyCode: string;
  fiscalYearStartMonth: number;
}
/** Base currency and fiscal-year start; falls back to USD / January when the role cannot read the organization. */
export function useOrgBits(): OrgBits & { loaded: boolean } {
  const q = useQuery({ queryKey: boKey('accounting-org'), queryFn: () => api<OrgBits>('/organization'), staleTime: 10 * 60_000, retry: false });
  return { baseCurrencyCode: q.data?.baseCurrencyCode ?? 'USD', fiscalYearStartMonth: q.data?.fiscalYearStartMonth ?? 1, loaded: !q.isLoading };
}

export function useMoney(currency?: string) {
  const org = useOrgBits();
  const cur = currency ?? org.baseCurrencyCode;
  return (v: string | number | null | undefined, c?: string) => (v === null || v === undefined || v === '' ? '-' : formatMoney(v, c ?? cur));
}
export function useDate() {
  const locale = useLocale();
  return (v: string | Date | null | undefined) => (v ? formatDate(v, locale) : '-');
}

// ------------------------------------------------------------------------------------------------ forms helpers
export const newKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);
export const nz = (v: string): string | undefined => (v.trim() === '' ? undefined : v.trim());

/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

export function ServerError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

/** Translated message for known accounting error codes, else the generic API message handling. */
export function useAccountingError() {
  const t = useTranslations('bo.accounting.errors');
  const generic = useErrorMessage();
  return (e: unknown): string => {
    if (e instanceof ApiError && e.code && t.has(e.code as 'PERIOD_CLOSED')) return t(e.code as 'PERIOD_CLOSED');
    return generic(e);
  };
}

// ------------------------------------------------------------------------------------------------ data hooks
export function useAccounts() {
  return useResource<Account[]>('accounting-accounts', '/accounting/accounts');
}

/** Native select of accounts grouped by type; `filter` narrows the choices (e.g. postable revenue accounts). */
export function AccountSelect({
  id, value, onChange, accounts, filter, placeholder, ariaInvalid, describedBy, className,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  accounts: Account[] | undefined;
  filter?: (a: Account) => boolean;
  placeholder?: string;
  ariaInvalid?: boolean;
  describedBy?: string;
  className?: string;
}) {
  const t = useTranslations('bo.accounting');
  const groups = useMemo(() => {
    const list = (accounts ?? []).filter((a) => (filter ? filter(a) : true));
    return ACCOUNT_TYPES.map((type) => ({ type, items: list.filter((a) => a.type === type) })).filter((g) => g.items.length > 0);
  }, [accounts, filter]);
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={ariaInvalid} aria-describedby={describedBy} className={className}>
      <option value="">{placeholder ?? t('common.selectAccount')}</option>
      {groups.map((g) => (
        <optgroup key={g.type} label={t(`types.${g.type}`)}>
          {g.items.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.name}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

interface ContactLite {
  id: string;
  name: string;
}
/** Search-and-pick contact (customer/supplier). Keeps the selected contact visible even when a later search no longer lists it. */
export function ContactPicker({ id, label, value, onChange, optionalText }: { id: string; label: string; value: ContactLite | null; onChange: (c: ContactLite | null) => void; optionalText?: string }) {
  const t = useTranslations('bo.accounting.common');
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setQ(term.trim()), 300);
    return () => clearTimeout(h);
  }, [term]);
  const list = useQuery({
    queryKey: boKey('accounting-contacts', q),
    queryFn: () => api<{ items: ContactLite[] }>(`/crm/contacts?pageSize=25${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    staleTime: 60_000,
    retry: false,
  });
  const items = list.data?.items ?? [];
  const options = value && !items.some((c) => c.id === value.id) ? [value, ...items] : items;
  return (
    <div className="space-y-2">
      <Field id={`${id}-search`} label={label} optionalText={optionalText}>
        {(a) => <Input {...a} type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder={t('searchContacts')} />}
      </Field>
      <Select
        id={id}
        aria-label={label}
        value={value?.id ?? ''}
        onChange={(e) => onChange(options.find((c) => c.id === e.target.value) ?? null)}
      >
        <option value="">{t('noContact')}</option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ dialogs
/** Confirmation with a free-text reason (reverse / void). */
export function ReasonDialog({
  open, onOpenChange, title, body, confirmLabel, onConfirm, pending, error, danger = true,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: (reason: string) => void;
  pending: boolean;
  error: string | null;
  danger?: boolean;
}) {
  const t = useTranslations('bo.accounting.common');
  const tc = useTranslations('bo.common');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-foreground/40 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[65] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-surface-raised p-6 shadow-lg focus-visible:outline-none">
          <Dialog.Title className="font-display text-lg font-bold">{title}</Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-muted-foreground">{body}</Dialog.Description>
          <div className="mt-4 space-y-3">
            <Field id="reason-text" label={t('reason')} optionalText={t('optional')}>
              {(a) => <Textarea {...a} rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
            <ServerError message={error} />
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {tc('actions.cancel')}
            </Button>
            <Button variant={danger ? 'danger' : 'primary'} size="sm" disabled={pending} onClick={() => onConfirm(reason.trim())}>
              {confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ------------------------------------------------------------------------------------------------ authenticated file download
/** Download an API response (CSV) with the bearer token: a plain link cannot carry the in-memory access token. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const send = () => fetch(`/api${path}`, { credentials: 'include', headers: getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {} });
  let res: Response;
  try {
    res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
  }
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) {
    let body: { code?: string; message?: string } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, body.code ?? `HTTP_${res.status}`, body.message ?? res.statusText);
  }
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

export function toParams(obj: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '' && v !== false) sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const sourceTone = (source: string): 'neutral' | 'info' | 'brand' => (source === 'MANUAL' ? 'brand' : source === 'REVERSAL' ? 'neutral' : 'info');

export function SectionCard({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="font-display text-base font-bold">{title}</h2>
        {actions}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Money({ value, currency, className }: { value: string; currency?: string; className?: string }) {
  const money = useMoney(currency);
  const neg = value.startsWith('-') && toUnits(value) !== 0n;
  return <span className={`tabular ${neg ? 'text-danger' : ''} ${className ?? ''}`}>{money(value)}</span>;
}
