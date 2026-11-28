'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormSheet, useCan, useResource, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { DEFAULT_TIMEZONE } from '@670biz/shared';
import { ApiError, getAccessToken, refreshSession } from '@/lib/http';

// ------------------------------------------------------------------ shared API shapes
export interface Opt {
  value: string;
  label: string;
}
export interface EmployeeOption {
  id: string;
  employeeNo: string;
  name: string;
  status: string;
  hasUser: boolean;
}
export interface Department {
  id: string;
  name: string;
  code: string | null;
  parentId: string | null;
  parentName: string | null;
  headEmployeeId: string | null;
  headName: string | null;
  employeeCount: number;
}
export interface BankAccountRow {
  id: string;
  name: string;
  isActive?: boolean;
}

export const ymd = (d: string | null | undefined) => (d ? d.slice(0, 10) : '');
/** Today's business date in the organization time zone (UTC would be "yesterday" for the first 9 hours of a Dili day). */
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const MONEY_RE = /^\d+(\.\d{1,4})?$/;
export const fmtMinutes = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
export const toOptions = (rows: { id: string; name: string }[] | undefined): Opt[] => (rows ?? []).map((r) => ({ value: r.id, label: r.name }));

/** Sum of 4-dp money strings using scaled BigInt arithmetic: a display preview only, the server total is the truth. */
export function sumMoney(values: string[]): string {
  let total = 0n;
  for (const v of values) {
    if (!MONEY_RE.test(v)) continue;
    const [i, f = ''] = v.split('.');
    total += BigInt(i!) * 10000n + BigInt(f.padEnd(4, '0'));
  }
  const whole = total / 10000n;
  const frac = (total % 10000n).toString().padStart(4, '0');
  return `${whole}.${frac}`;
}

export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_ERROR' || !Array.isArray(e.details)) return {};
  const out: Record<string, string> = {};
  for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.message && !out[d.path]) out[d.path] = d.message;
  return out;
}

// ------------------------------------------------------------------ data helpers
export function useEmployeeOptions() {
  const can = useCan('employee:read');
  return useResource<EmployeeOption[]>('hr-options', can ? '/hr/employees/options' : null);
}
export function useDepartments() {
  const can = useCan('employee:read');
  return useResource<Department[]>('hr-departments', can ? '/hr/departments' : null);
}
export function useBankAccounts() {
  const can = useCan('bank_account:read');
  return useResource<BankAccountRow[]>('hr-banks', can ? '/accounting/bank-accounts' : null);
}

/** Authenticated download (the API needs the bearer token, so a plain link would not work). */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const send = () => fetch(`/api${path}`, { credentials: 'include', headers: getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {} });
  let res = await send();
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
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ------------------------------------------------------------------ layout bits
export function Section({ title, actions, children, className }: { title: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </CardHeader>
      <CardContent className="p-4 pt-1">{children}</CardContent>
    </Card>
  );
}

export function KeyVal({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-3">
      <dt className="w-40 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm font-medium">{children || <span className="text-muted-foreground">-</span>}</dd>
    </div>
  );
}

/** Minimal controlled checkbox with a real label. */
export function CheckField({ id, label, checked, onChange, disabled }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label htmlFor={id} className="flex min-h-[2.75rem] cursor-pointer items-center gap-2 text-sm font-medium">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 rounded border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      {label}
    </label>
  );
}

// ------------------------------------------------------------------ config-driven form sheet
export type FieldType = 'text' | 'email' | 'number' | 'money' | 'percent' | 'date' | 'time' | 'datetime' | 'select' | 'textarea' | 'checkbox';
export interface FieldDef {
  name: string;
  label: string;
  type?: FieldType;
  options?: Opt[];
  /** Empty choice in a select (e.g. "None"). */
  emptyLabel?: string;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  maxLength?: number;
  wide?: boolean;
  disabled?: boolean;
}
export type FormValues = Record<string, string | boolean>;

/**
 * Generic create/edit slide-over: validation comes from the field definitions (translated messages),
 * API field errors are shown next to the field and any other failure inline.
 */
export function ConfigFormSheet({
  open,
  onOpenChange,
  title,
  description,
  fields,
  initial,
  submitLabel,
  onSubmit,
  formId,
  width = 'md',
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  fields: FieldDef[];
  initial: FormValues;
  submitLabel?: string;
  /** Throw (reject) to keep the sheet open and show the error. */
  onSubmit: (values: FormValues) => Promise<unknown>;
  formId: string;
  width?: 'md' | 'lg' | 'xl';
  children?: React.ReactNode;
}) {
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const shape: Record<string, z.ZodType> = {};
    for (const f of fields) {
      if (f.type === 'checkbox') {
        shape[f.name] = z.boolean();
        continue;
      }
      let s: z.ZodType<string> = z.string().trim();
      if (f.required) s = z.string().trim().min(1, req);
      const check = (re: RegExp, msg: string) => (s = s.refine((v) => v === '' || re.test(v), msg));
      if (f.type === 'money') check(MONEY_RE, tc('errors.invalidAmount'));
      else if (f.type === 'percent') check(/^\d{1,3}(\.\d{1,4})?$/, tc('errors.invalidNumber'));
      else if (f.type === 'number') check(/^-?\d+(\.\d+)?$/, tc('errors.invalidNumber'));
      else if (f.type === 'date') check(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate'));
      else if (f.type === 'time') check(/^([01]\d|2[0-3]):[0-5]\d$/, tc('errors.invalidDate'));
      else if (f.type === 'email') check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, tc('errors.validation'));
      if (f.maxLength) s = s.refine((v) => v.length <= f.maxLength!, tc('errors.validation'));
      shape[f.name] = s;
    }
    return z.object(shape);
  }, [fields, tc]);

  const form = useForm<FormValues>({ resolver: zodResolver(schema) as never, defaultValues: initial });
  const { register, handleSubmit, reset, setError, formState } = form;
  useEffect(() => {
    if (open) {
      reset(initial);
      setFormError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = handleSubmit(async (values) => {
    setBusy(true);
    setFormError(null);
    try {
      await onSubmit(values);
      onOpenChange(false);
    } catch (e) {
      const fe = fieldErrors(e);
      const known = Object.keys(fe).filter((k) => fields.some((f) => f.name === k));
      for (const k of known) setError(k, { message: fe[k] });
      if (!known.length) setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      width={width}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            {submitLabel ?? tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {fields.map((f) => {
          const id = `${formId}-${f.name}`;
          const err = formState.errors[f.name]?.message as string | undefined;
          const span = f.wide || f.type === 'textarea' ? 'sm:col-span-2' : '';
          if (f.type === 'checkbox') {
            return (
              <div key={f.name} className={`${span} sm:col-span-2`}>
                <label htmlFor={id} className="flex min-h-[2.75rem] cursor-pointer items-center gap-2 text-sm font-medium">
                  <input id={id} type="checkbox" disabled={f.disabled} {...register(f.name)} className="h-4 w-4 rounded border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                  {f.label}
                </label>
                {f.hint ? <p className="text-xs text-muted-foreground">{f.hint}</p> : null}
              </div>
            );
          }
          return (
            <Field key={f.name} id={id} label={f.label} error={err} hint={f.hint} required={f.required} className={span}>
              {(aria) =>
                f.type === 'select' ? (
                  <Select {...aria} disabled={f.disabled} {...register(f.name)}>
                    {!f.required || f.emptyLabel ? <option value="">{f.emptyLabel ?? tc('fields.none')}</option> : null}
                    {f.options?.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : f.type === 'textarea' ? (
                  <Textarea {...aria} disabled={f.disabled} placeholder={f.placeholder} {...register(f.name)} />
                ) : (
                  <Input
                    {...aria}
                    disabled={f.disabled}
                    placeholder={f.placeholder}
                    type={f.type === 'date' ? 'date' : f.type === 'time' ? 'time' : f.type === 'datetime' ? 'datetime-local' : f.type === 'email' ? 'email' : 'text'}
                    inputMode={f.type === 'money' || f.type === 'percent' || f.type === 'number' ? 'decimal' : undefined}
                    {...register(f.name)}
                  />
                )
              }
            </Field>
          );
        })}
        {children}
        {formError ? (
          <p role="alert" className="text-sm font-medium text-danger sm:col-span-2">
            {formError}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

/** "" -> null for optional fields. */
export const nz = (v: string | boolean | undefined): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
export const str = (v: string | boolean | undefined): string => (typeof v === 'string' ? v : '');
export const bool = (v: string | boolean | undefined): boolean => v === true;
