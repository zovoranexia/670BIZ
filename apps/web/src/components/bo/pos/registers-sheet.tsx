'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api, ApiError } from '@/lib/http';
import { boKey, FormSheet, StatusBadge, useApiMutation, useConfirm, useErrorMessage, useList } from '@/components/bo';
import type { Register } from './pos-shared';
import type { PayAccount } from './pay-dialog';

interface Form {
  id?: string;
  name: string;
  code: string;
  warehouseId: string;
  defaultBankAccountId: string;
  receiptHeader: string;
  receiptFooter: string;
  isActive: boolean;
}
const blank: Form = { name: '', code: '', warehouseId: '', defaultBankAccountId: '', receiptHeader: '', receiptFooter: '', isActive: true };
const RES = ['pos-registers', 'pos-sessions'];

/** Manage registers (pos:manage): name, code, warehouse, cash drawer account and receipt texts. */
export function RegistersSheet({ open, onOpenChange, accounts }: { open: boolean; onOpenChange: (o: boolean) => void; accounts: PayAccount[] }) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const message = useErrorMessage();
  const [form, setForm] = useState<Form | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const list = useList<Register>('pos-registers', '/pos/registers', { pageSize: 100 }, { enabled: open });
  const warehouses = useQuery({
    queryKey: boKey('pos-warehouses'),
    queryFn: async () => {
      const r = await api<{ items?: { id: string; name: string; isActive?: boolean }[] } | { id: string; name: string; isActive?: boolean }[]>('/inventory/warehouses?pageSize=100');
      return (Array.isArray(r) ? r : (r.items ?? [])).filter((w) => w.isActive !== false);
    },
    enabled: open,
    retry: false,
  });
  useEffect(() => {
    if (!open) setForm(null);
  }, [open]);

  const save = useApiMutation<Form, Register>({
    resource: RES,
    silentError: true,
    mutationFn: (f) => {
      const body = { name: f.name.trim(), code: f.code.trim(), warehouseId: f.warehouseId || null, defaultBankAccountId: f.defaultBankAccountId || null, receiptHeader: f.receiptHeader.trim() || null, receiptFooter: f.receiptFooter.trim() || null, isActive: f.isActive };
      return f.id ? api<Register>(`/pos/registers/${f.id}`, { method: 'PATCH', body }) : api<Register>('/pos/registers', { method: 'POST', body });
    },
    successMessage: tc('toast.saved'),
    onSuccess: () => setForm(null),
  });
  const remove = useApiMutation<string>({ resource: RES, mutationFn: (id) => api(`/pos/registers/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const submit = () => {
    if (!form) return;
    const e: Record<string, string> = {};
    if (!form.name.trim()) e.name = tc('errors.required');
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(form.code.trim())) e.code = t('registers.errors.code');
    setErrs(e);
    if (!Object.keys(e).length) save.mutate(form);
  };
  const apiFieldError = save.error instanceof ApiError && save.error.code === 'REGISTER_CODE_TAKEN' ? t('registers.errors.codeTaken') : '';

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={form ? (form.id ? t('registers.edit') : t('registers.new')) : t('registers.title')}
      description={form ? undefined : t('registers.desc')}
      width="lg"
      footer={
        form ? (
          <>
            <Button variant="ghost" onClick={() => setForm(null)}>
              {tc('actions.cancel')}
            </Button>
            <Button onClick={submit} disabled={save.isPending}>
              {tc('actions.save')}
            </Button>
          </>
        ) : (
          <Button onClick={() => { setErrs({}); setForm({ ...blank }); }}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('registers.new')}
          </Button>
        )
      }
    >
      {form ? (
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field id="rg-name" label={tc('fields.name')} required error={errs.name}>
            {(aria) => <Input {...aria} value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <Field id="rg-code" label={t('registers.code')} required error={errs.code || apiFieldError} hint={t('registers.codeHint')}>
            {(aria) => <Input {...aria} value={form.code} maxLength={20} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />}
          </Field>
          <Field id="rg-wh" label={t('registers.warehouse')} hint={t('registers.warehouseHint')}>
            {(aria) => (
              <Select {...aria} value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
                <option value="">{t('registers.defaultWarehouse')}</option>
                {warehouses.data?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="rg-cash" label={t('registers.cashAccount')} hint={t('registers.cashAccountHint')}>
            {(aria) => (
              <Select {...aria} value={form.defaultBankAccountId} onChange={(e) => setForm({ ...form, defaultBankAccountId: e.target.value })}>
                <option value="">{t('registers.firstCash')}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="rg-head" label={t('registers.header')} optionalText={tc('fields.none')}>
            {(aria) => <Textarea {...aria} rows={2} maxLength={500} value={form.receiptHeader} onChange={(e) => setForm({ ...form, receiptHeader: e.target.value })} />}
          </Field>
          <Field id="rg-foot" label={t('registers.footer')} optionalText={tc('fields.none')}>
            {(aria) => <Textarea {...aria} rows={2} maxLength={500} value={form.receiptFooter} onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })} />}
          </Field>
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
            {t('registers.active')}
          </label>
          {save.error ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">{message(save.error)}</p> : null}
        </form>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {list.data?.items.length === 0 ? <li className="p-4 text-sm text-muted-foreground">{t('registers.none')}</li> : null}
          {list.data?.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <p className="font-semibold">
                  {r.name} <span className="text-xs font-normal text-muted-foreground">({r.code})</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {r.warehouse?.name ?? t('registers.defaultWarehouse')} - {r.defaultBankAccount?.name ?? t('registers.firstCash')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={r.isActive ? 'ACTIVE' : 'INACTIVE'} label={r.isActive ? tc('fields.active') : tc('fields.inactive')} />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`${tc('actions.edit')} ${r.name}`}
                  onClick={() => {
                    setErrs({});
                    setForm({ id: r.id, name: r.name, code: r.code, warehouseId: r.warehouseId ?? '', defaultBankAccountId: r.defaultBankAccountId ?? '', receiptHeader: r.receiptHeader ?? '', receiptFooter: r.receiptFooter ?? '', isActive: r.isActive });
                  }}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger"
                  aria-label={`${tc('actions.delete')} ${r.name}`}
                  onClick={async () => {
                    if (await confirm({ danger: true, title: t('registers.deleteTitle', { name: r.name }), body: t('registers.deleteBody') })) remove.mutate(r.id);
                  }}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </FormSheet>
  );
}
