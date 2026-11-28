'use client';

import { useLocale, useTranslations } from 'next-intl';
import { DEFAULT_CURRENCY } from '@670biz/shared';
import { useCan, useResource } from '@/components/bo';
import { Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { ApiError } from '@/lib/http';

// ---------------------------------------------------------------------------------------------- types
export interface Owner {
  id: string;
  name: string;
  email: string;
}
export interface CustomerGroup {
  id: string;
  name: string;
  description: string | null;
  discountPercent: string;
  _count?: { contacts: number };
}
export type CustomFieldType = 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'DATE' | 'SELECT' | 'MULTI_SELECT' | 'BOOLEAN' | 'URL' | 'EMAIL' | 'PHONE';
export interface CustomFieldDef {
  id: string;
  entityType: 'CONTACT' | 'LEAD';
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[] | null;
  isRequired: boolean;
  isActive: boolean;
  sortOrder: number;
  labelTranslations?: Record<string, string> | null;
}
export interface ContactAddress {
  id: string;
  type: 'BILLING' | 'SHIPPING' | 'OTHER';
  isDefault: boolean;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}
export interface Contact {
  id: string;
  type: 'PERSON' | 'COMPANY';
  isCustomer: boolean;
  isSupplier: boolean;
  code: string | null;
  name: string;
  firstName: string | null;
  lastName: string | null;
  companyId: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  website: string | null;
  taxId: string | null;
  currencyCode: string | null;
  paymentTermsDays: number | null;
  creditLimit: string | null;
  customerGroupId: string | null;
  ownerId: string | null;
  source: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  preferredLocale: 'en' | 'pt' | 'tet' | 'id' | null;
  tags: string[];
  customFields: Record<string, unknown> | null;
  marketingOptOut: boolean;
  createdAt: string;
  customerGroup?: { id: string; name: string } | null;
}
export interface Stage {
  id: string;
  name: string;
  sortOrder: number;
  probability: number;
  type: 'OPEN' | 'WON' | 'LOST';
  color: string | null;
  _count?: { leads: number };
}
export interface Lead {
  id: string;
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  source: string | null;
  stageId: string;
  status: 'OPEN' | 'CONVERTED' | 'LOST';
  ownerId: string | null;
  score: number;
  expectedValue: string | null;
  currencyCode: string | null;
  expectedCloseDate: string | null;
  nextFollowUpAt: string | null;
  lostReason: string | null;
  convertedAt: string | null;
  convertedContactId: string | null;
  tags: string[];
  customFields: Record<string, unknown> | null;
  createdAt: string;
  stage?: { id: string; name: string; type: 'OPEN' | 'WON' | 'LOST'; probability?: number };
  owner?: { id: string; name: string } | null;
}

export const INTERACTION_TYPES = ['CALL', 'EMAIL', 'MEETING', 'SMS', 'WHATSAPP', 'VISIT', 'NOTE'] as const;
export interface Interaction {
  id: string;
  type: (typeof INTERACTION_TYPES)[number];
  subject: string | null;
  body: string | null;
  occurredAt: string;
  durationMinutes: number | null;
  outcome: string | null;
  followUpAt: string | null;
}

// ---------------------------------------------------------------------------------------------- data hooks
export function useOwners(kind: 'contact' | 'lead' = 'contact'): Owner[] {
  const allowed = useCan(kind === 'lead' ? 'lead:read' : 'contact:read');
  const q = useResource<Owner[]>('owners', allowed ? (kind === 'lead' ? '/crm/lead-owners' : '/crm/owners') : null);
  return q.data ?? [];
}

export function useGroups(): CustomerGroup[] {
  const allowed = useCan('customer_group:read');
  const q = useResource<CustomerGroup[]>('crm-groups', allowed ? '/crm/customer-groups' : null);
  return q.data ?? [];
}

export function useCustomFields(entity: 'CONTACT' | 'LEAD'): CustomFieldDef[] {
  const allowed = useCan('custom_field:read');
  const q = useResource<CustomFieldDef[]>('crm-custom-fields', allowed ? `/crm/custom-fields?entityType=${entity}` : null);
  return (q.data ?? []).filter((d) => d.isActive).sort((a, b) => a.sortOrder - b.sortOrder);
}

/** The organization's base currency (needs organization:read; falls back to the platform default). */
export function useBaseCurrency(): string {
  const allowed = useCan('organization:read');
  const q = useResource<{ baseCurrencyCode: string }>('organization', allowed ? '/organization' : null);
  return q.data?.baseCurrencyCode ?? DEFAULT_CURRENCY;
}

// ---------------------------------------------------------------------------------------------- misc helpers
/** Field-level messages from a 400 VALIDATION_ERROR (`details: [{ path, message }]`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

export const nz = (v: string): string | null => (v.trim() === '' ? null : v.trim());
export const splitTags = (v: string): string[] => [...new Set(v.split(/[,;]/).map((t) => t.trim()).filter(Boolean))];

export function Initials({ name }: { name: string }) {
  const text = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-tint text-[11px] font-bold text-brand-primary">
      {text || '?'}
    </span>
  );
}

/** Browser download of generated text (CSV export). */
export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** RFC 4180 CSV reader (quotes, escaped quotes, CRLF, BOM); the delimiter (comma, semicolon or tab) is detected from the first line. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delim = count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

// ---------------------------------------------------------------------------------------------- custom field inputs
/** The label in the UI language when the definition carries a translation, else the base label. */
export function useFieldLabel() {
  const locale = useLocale();
  return (d: CustomFieldDef) => d.labelTranslations?.[locale] || d.label;
}

/** One input per custom-field definition; `values` holds the typed value (string, number, boolean or string[]). */
export function CustomFieldInputs({
  defs,
  values,
  onChange,
  errors,
  idPrefix,
}: {
  defs: CustomFieldDef[];
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  errors: Record<string, string>;
  idPrefix: string;
}) {
  const t = useTranslations('bo.crm.customFields');
  const label = useFieldLabel();
  if (!defs.length) return null;
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 text-sm font-semibold">{t('title')}</legend>
      {defs.map((d) => {
        const id = `${idPrefix}-${d.key}`;
        const err = errors[`customFields.${d.key}`];
        const v = values[d.key];
        const text = label(d) + (d.isRequired ? ' *' : '');
        const shell = (control: React.ReactNode) => (
          <div key={d.key}>
            <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
              {text}
            </label>
            {control}
            {err ? (
              <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs font-medium text-danger">
                {err}
              </p>
            ) : null}
          </div>
        );
        const common = { id, 'aria-invalid': !!err, 'aria-describedby': err ? `${id}-error` : undefined };
        switch (d.type) {
          case 'TEXTAREA':
            return shell(<Textarea {...common} value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value)} />);
          case 'NUMBER':
            return shell(<Input {...common} type="number" step="any" value={typeof v === 'number' ? String(v) : ''} onChange={(e) => onChange(d.key, e.target.value === '' ? undefined : Number(e.target.value))} />);
          case 'DATE':
            return shell(<Input {...common} type="date" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value || undefined)} />);
          case 'SELECT':
            return shell(
              <Select {...common} value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value || undefined)}>
                <option value="" />
                {(d.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>,
            );
          case 'MULTI_SELECT': {
            const sel = Array.isArray(v) ? (v as string[]) : [];
            return (
              <div key={d.key} role="group" aria-labelledby={`${id}-legend`}>
                <p id={`${id}-legend`} className="mb-1.5 text-sm font-medium">
                  {text}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {(d.options ?? []).map((o) => (
                    <label key={o} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" checked={sel.includes(o)} onChange={(e) => onChange(d.key, e.target.checked ? [...sel, o] : sel.filter((x) => x !== o))} />
                      {o}
                    </label>
                  ))}
                </div>
                {err ? (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-danger">
                    {err}
                  </p>
                ) : null}
              </div>
            );
          }
          case 'BOOLEAN':
            return (
              <div key={d.key} className="flex items-center justify-between gap-3">
                <label htmlFor={id} className="text-sm font-medium">
                  {text}
                </label>
                <Switch id={id} checked={v === true} onCheckedChange={(c) => onChange(d.key, c)} />
              </div>
            );
          case 'EMAIL':
            return shell(<Input {...common} type="email" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value)} />);
          case 'URL':
            return shell(<Input {...common} type="url" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value)} />);
          case 'PHONE':
            return shell(<Input {...common} type="tel" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value)} />);
          default:
            return shell(<Input {...common} value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(d.key, e.target.value)} />);
        }
      })}
    </fieldset>
  );
}

/** Drops empty values so the API stores a clean object. */
export function cleanCustomFields(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))));
}

/** Read-only rendering of a custom-field value. */
export function formatCustomValue(v: unknown, yes: string, no: string): string {
  if (typeof v === 'boolean') return v ? yes : no;
  if (Array.isArray(v)) return v.join(', ');
  return v === undefined || v === null ? '' : String(v);
}
