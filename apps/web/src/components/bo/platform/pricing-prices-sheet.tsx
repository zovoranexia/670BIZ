'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { formatMoney } from '@/lib/format';
import { EmptyState, FormSheet, StatusBadge, useConfirm } from '@/components/bo';
import { ALLOWED_PRICE_KINDS } from '@670biz/shared';
import { type Plan, type Price, type PriceKind } from './pricing-plan-form';
import { applyApiFieldErrors, SwitchField, trimDecimal, useCodedMutation } from './platform2-ui';

interface Values {
  kind: PriceKind;
  currencyCode: string;
  amount: string;
  isActive: boolean;
}
/** What the website and invoices can bill: a positive amount in whole cents (at most 2 decimals). */
const PRICE_RE = /^\d{1,7}(\.\d{1,2})?$/;
const blank: Values = { kind: 'LICENSE_ONE_TIME', currencyCode: 'USD', amount: '', isActive: true };

/**
 * Price editor of one plan. Amounts are decimal STRINGS end to end (never parsed to a float); the API upserts by
 * (kind, currency), so re-saving an existing combination just changes its amount.
 */
export function PricesSheet({ open, onOpenChange, plan, canManage }: { open: boolean; onOpenChange: (o: boolean) => void; plan: Plan | null; canManage: boolean }) {
  const t = useTranslations('bo.platform.pricing');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  // A perpetual plan has a license price and an optional renewal; a managed plan has setup, monthly and annual hosting.
  const kinds = (plan ? ALLOWED_PRICE_KINDS[plan.model] : []) as readonly PriceKind[];
  const blankFor = (): Values => ({ ...blank, kind: kinds[0] ?? blank.kind });

  const schema = useMemo(
    () =>
      z.object({
        kind: z.enum(['LICENSE_ONE_TIME', 'SETUP_FEE', 'HOSTING_MONTHLY', 'HOSTING_ANNUAL', 'SUPPORT_RENEWAL_ANNUAL']),
        currencyCode: z.string().trim().regex(/^[A-Za-z]{3}$/, t('priceForm.errors.currency')),
        amount: z.string().trim().refine((v) => PRICE_RE.test(v) && Number(v) > 0, t('priceForm.errors.amount')),
        isActive: z.boolean(),
      }),
    [t],
  );
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank });
  useEffect(() => {
    if (open) {
      form.reset(blankFor());
      setEditingId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, plan?.id]);

  const codes = { PRICE_IN_USE: t('errors.PRICE_IN_USE') };
  const upsert = useCodedMutation<Values>({
    resource: 'platform-pricing',
    quiet: true,
    codes,
    successMessage: t('toast.priceSaved'),
    mutationFn: (v) => api(`/licensing/pricing/plans/${plan!.id}/prices`, { method: 'POST', body: { kind: v.kind, currencyCode: v.currencyCode.trim().toUpperCase(), amount: v.amount.trim(), isActive: v.isActive } }),
    onSuccess: () => {
      form.reset(blankFor());
      setEditingId(null);
    },
  });
  const toggle = useCodedMutation<{ id: string; isActive: boolean }>({
    resource: 'platform-pricing',
    codes,
    successMessage: t('toast.priceSaved'),
    mutationFn: ({ id, isActive }) => api(`/licensing/pricing/prices/${id}`, { method: 'PATCH', body: { isActive } }),
  });
  const remove = useCodedMutation<string>({
    resource: 'platform-pricing',
    codes,
    successMessage: t('toast.priceDeleted'),
    mutationFn: (id) => api(`/licensing/pricing/prices/${id}`, { method: 'DELETE' }),
  });

  const submit = form.handleSubmit((v) => upsert.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, ['kind', 'currencyCode', 'amount', 'isActive']) }));
  const err = form.formState.errors;
  const startEdit = (p: Price) => {
    setEditingId(p.id);
    form.reset({ kind: p.kind, currencyCode: p.currencyCode, amount: trimDecimal(p.amount), isActive: p.isActive });
  };
  const onDelete = async (p: Price) => {
    if (await confirm({ danger: true, title: t('priceForm.deleteTitle'), body: t('priceForm.deleteBody', { kind: t(`priceKind.${p.kind}`), currency: p.currencyCode }) })) remove.mutate(p.id);
  };
  const prices = plan?.prices ?? [];

  return (
    <FormSheet open={open} onOpenChange={onOpenChange} title={t('priceForm.title', { name: plan?.name ?? '' })} description={t('priceForm.description')} width="lg" footer={<Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>{tc('actions.close')}</Button>}>
      {prices.length === 0 ? (
        <EmptyState title={t('priceForm.empty')}>{t('priceForm.emptyBody')}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[30rem] border-collapse text-sm">
            <caption className="sr-only">{t('priceForm.title', { name: plan?.name ?? '' })}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('priceForm.kind')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('priceForm.amount')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('priceForm.active')}</th>
                {canManage ? <th scope="col" className="px-3 py-2.5 text-right font-semibold"><span className="sr-only">{tc('actions.actions')}</span></th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {prices.map((p) => (
                <tr key={p.id} className={editingId === p.id ? 'bg-surface-sunken/60' : ''}>
                  <td className="px-3 py-2.5">{t(`priceKind.${p.kind}`)}</td>
                  <td className="tabular px-3 py-2.5 text-right font-semibold">{formatMoney(p.amount, p.currencyCode)}</td>
                  <td className="px-3 py-2.5">
                    {canManage ? (
                      <div className="flex items-center gap-2">
                        <Switch checked={p.isActive} onCheckedChange={(v) => toggle.mutate({ id: p.id, isActive: v })} disabled={toggle.isPending} aria-label={t('priceForm.toggleAria', { kind: t(`priceKind.${p.kind}`), currency: p.currencyCode })} />
                        <span className="text-xs text-muted-foreground">{p.isActive ? tc('fields.active') : tc('fields.inactive')}</span>
                      </div>
                    ) : (
                      <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} label={p.isActive ? tc('fields.active') : tc('fields.inactive')} />
                    )}
                  </td>
                  {canManage ? (
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <Button variant="ghost" size="sm" className="h-8" onClick={() => startEdit(p)} aria-label={t('priceForm.editAria', { kind: t(`priceKind.${p.kind}`), currency: p.currencyCode })}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" className="h-8 text-danger hover:text-danger" onClick={() => void onDelete(p)} disabled={remove.isPending} aria-label={t('priceForm.deleteAria', { kind: t(`priceKind.${p.kind}`), currency: p.currencyCode })}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage ? (
        <form onSubmit={submit} noValidate className="mt-6 space-y-4 rounded-xl border border-border p-4" aria-label={editingId ? t('priceForm.editHeading') : t('priceForm.addHeading')}>
          <h3 className="font-display text-sm font-bold">{editingId ? t('priceForm.editHeading') : t('priceForm.addHeading')}</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="pr-kind" label={t('priceForm.kind')} error={err.kind?.message} className="sm:col-span-3">
              {(a) => (
                <Select {...a} {...form.register('kind')}>
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {t(`priceKind.${k}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="pr-currency" label={t('priceForm.currency')} error={err.currencyCode?.message}>
              {(a) => <Input {...a} {...form.register('currencyCode')} maxLength={3} autoComplete="off" className="uppercase" />}
            </Field>
            <Field id="pr-amount" label={t('priceForm.amount')} hint={t('priceForm.amountHint')} error={err.amount?.message} className="sm:col-span-2">
              {(a) => <Input {...a} {...form.register('amount')} inputMode="decimal" autoComplete="off" placeholder="990.00" />}
            </Field>
          </div>
          <SwitchField label={t('priceForm.active')} checked={form.watch('isActive')} onCheckedChange={(v) => form.setValue('isActive', v, { shouldDirty: true })} />
          <div className="flex justify-end gap-2">
            {editingId ? (
              <Button type="button" variant="outline" size="sm" onClick={() => { form.reset(blankFor()); setEditingId(null); }}>
                {t('priceForm.cancelEdit')}
              </Button>
            ) : null}
            <Button type="submit" size="sm" disabled={upsert.isPending || !plan}>
              {editingId ? tc('actions.save') : t('priceForm.addPrice')}
            </Button>
          </div>
        </form>
      ) : null}
    </FormSheet>
  );
}
