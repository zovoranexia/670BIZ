'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Building2, CalendarClock, Plus, TrendingDown } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, RowLink, StatCard, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useList, useListState, useResource, type Column, type Paged } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import {
  AccountSelect, addMonthsToYm, fieldErrors, isAmount, isPositiveAmount, Money, monthOf, newKey, nz, orgToday, ServerError, toUnits, useAccountingError, useAccounts, useDate, useMoney, type BankAccountRow,
} from './lib';

export interface FixedAsset {
  id: string;
  assetNumber: string;
  name: string;
  category: string | null;
  serialNumber: string | null;
  location: string | null;
  purchaseDate: string;
  purchaseCost: string;
  salvageValue: string;
  usefulLifeMonths: number;
  depreciationMethod: 'STRAIGHT_LINE' | 'DECLINING_BALANCE';
  accumulatedDepreciation: string;
  status: 'ACTIVE' | 'FULLY_DEPRECIATED' | 'DISPOSED';
  disposedAt: string | null;
  disposalAmount: string | null;
  notes: string | null;
  bookValue: string;
  depreciableBase: string;
}
type AssetPage = Paged<FixedAsset> & { totals: { cost: string; accumulatedDepreciation: string; bookValue: string } };

const METHODS = ['STRAIGHT_LINE', 'DECLINING_BALANCE'] as const;

export function FixedAssetsView() {
  const t = useTranslations('bo.accounting.assets');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const money = useMoney();
  const canCreate = useCan('fixed_asset:create');
  const canRun = useCan('fixed_asset:update');
  const ls = useListState({ status: '' });
  const list = useList<FixedAsset>('accounting-assets', '/accounting/fixed-assets', ls.params);
  const page = list.data as AssetPage | undefined;
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState(false);

  const cols: Column<FixedAsset>[] = [
    { key: 'number', header: t('number'), cell: (a) => <RowLink href={`/app/accounting/fixed-assets/${a.id}`}>{a.assetNumber}</RowLink> },
    { key: 'name', header: tc('fields.name'), cell: (a) => <span>{a.name}</span> },
    { key: 'category', header: tc('fields.category'), hideBelow: 'lg', cell: (a) => a.category ?? '' },
    { key: 'date', header: t('inService'), hideBelow: 'md', cell: (a) => <span className="tabular">{fmtDate(a.purchaseDate)}</span> },
    { key: 'cost', header: t('cost'), align: 'right', hideBelow: 'sm', cell: (a) => <Money value={a.purchaseCost} /> },
    { key: 'book', header: t('bookValue'), align: 'right', cell: (a) => <Money value={a.bookValue} /> },
    { key: 'status', header: tc('fields.status'), cell: (a) => <StatusBadge status={a.status === 'FULLY_DEPRECIATED' ? 'COMPLETED' : a.status === 'DISPOSED' ? 'CLOSED' : 'ACTIVE'} label={t(`status.${a.status}`)} /> },
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            {canRun ? (
              <Button variant="outline" size="sm" onClick={() => setRunning(true)}>
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                {t('runDepreciation')}
              </Button>
            ) : null}
            {canCreate ? (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('new')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <StatCard label={t('totalCost')} value={page ? money(page.totals.cost) : undefined} loading={list.isLoading} icon={Building2} hint={t('totalsHint')} />
        <StatCard label={t('totalDepreciation')} value={page ? money(page.totals.accumulatedDepreciation) : undefined} loading={list.isLoading} icon={TrendingDown} />
        <StatCard label={t('totalBook')} value={page ? money(page.totals.bookValue) : undefined} loading={list.isLoading} icon={Building2} />
      </div>
      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(a) => a.id}
        rowHref={(a) => `/app/accounting/fixed-assets/${a.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('search')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[10rem]">
            <option value="">{t('allStatuses')}</option>
            {(['ACTIVE', 'FULLY_DEPRECIATED', 'DISPOSED'] as const).map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </Select>
        }
      />
      <AssetSheet asset={null} open={creating} onOpenChange={setCreating} />
      <RunDepreciationSheet open={running} onOpenChange={setRunning} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------ register / edit
export function AssetSheet({ asset, open, onOpenChange }: { asset: FixedAsset | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.assets');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const accounts = useAccounts();
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [key, setKey] = useState(newKey);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z
        .object({
          name: z.string().trim().min(1, tc('errors.required')).max(160),
          category: z.string().trim().max(80),
          serialNumber: z.string().trim().max(80),
          location: z.string().trim().max(120),
          purchaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
          purchaseCost: z.string().trim().refine(isPositiveAmount, tc('errors.invalidAmount')),
          salvageValue: z.string().trim().refine((v) => v === '' || isAmount(v), tc('errors.invalidAmount')),
          usefulLifeMonths: z.string().trim().regex(/^\d+$/, tc('errors.invalidNumber')).refine((v) => Number(v) >= 1 && Number(v) <= 1200, tc('errors.invalidNumber')),
          depreciationMethod: z.enum(METHODS),
          assetAccountId: z.string(),
          payFromBankAccountId: z.string(),
          notes: z.string().trim().max(1000),
        })
        .superRefine((v, ctx) => {
          if (isPositiveAmount(v.purchaseCost) && toUnits(v.salvageValue || '0') >= toUnits(v.purchaseCost)) ctx.addIssue({ code: 'custom', path: ['salvageValue'], message: t('errors.salvage') });
          if (!asset && !v.assetAccountId) ctx.addIssue({ code: 'custom', path: ['assetAccountId'], message: tc('errors.required') });
        }),
    [t, tc, asset],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (a: FixedAsset | null): Values => ({
    name: a?.name ?? '', category: a?.category ?? '', serialNumber: a?.serialNumber ?? '', location: a?.location ?? '', purchaseDate: a ? a.purchaseDate.slice(0, 10) : orgToday(),
    purchaseCost: a ? String(Number(a.purchaseCost)) : '', salvageValue: a ? String(Number(a.salvageValue)) : '', usefulLifeMonths: a ? String(a.usefulLifeMonths) : '36', depreciationMethod: a?.depreciationMethod ?? 'STRAIGHT_LINE',
    assetAccountId: '', payFromBankAccountId: '', notes: a?.notes ?? '',
  });
  const { register, handleSubmit, reset, setError, setValue, watch, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(asset) });
  useEffect(() => {
    if (open) {
      reset(toValues(asset));
      setKey(newKey());
      setServerError(null);
    }
  }, [open, asset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const assetAccountId = watch('assetAccountId');
  const all = accounts.data ?? [];
  const fixed = all.filter((a) => a.type === 'ASSET' && a.isPostable && a.isActive && a.subtype === 'FIXED_ASSET');
  const assetChoices = fixed.length > 0 ? fixed : all.filter((a) => a.type === 'ASSET' && a.isPostable && a.isActive && a.subtype !== 'ACCUMULATED_DEPRECIATION');

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-assets', 'accounting-accounts', 'accounting-banks', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (body) => (asset ? api(`/accounting/fixed-assets/${asset.id}`, { method: 'PATCH', body }) : api('/accounting/fixed-assets', { method: 'POST', body })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    let body: Record<string, unknown>;
    if (asset) {
      body = { name: v.name, category: nz(v.category) ?? null, serialNumber: nz(v.serialNumber) ?? null, location: nz(v.location) ?? null, notes: nz(v.notes) ?? null };
      // Financial terms are sent only when changed: the server refuses any of them once depreciation exists.
      if (v.purchaseDate !== asset.purchaseDate.slice(0, 10)) body.purchaseDate = v.purchaseDate;
      if (toUnits(v.purchaseCost) !== toUnits(asset.purchaseCost)) body.purchaseCost = v.purchaseCost.trim();
      if (toUnits(v.salvageValue || '0') !== toUnits(asset.salvageValue)) body.salvageValue = v.salvageValue.trim() || '0';
      if (Number(v.usefulLifeMonths) !== asset.usefulLifeMonths) body.usefulLifeMonths = Number(v.usefulLifeMonths);
      if (v.depreciationMethod !== asset.depreciationMethod) body.depreciationMethod = v.depreciationMethod;
    } else {
      body = {
        name: v.name, category: nz(v.category), serialNumber: nz(v.serialNumber), location: nz(v.location), purchaseDate: v.purchaseDate, purchaseCost: v.purchaseCost.trim(), salvageValue: v.salvageValue.trim() || '0',
        usefulLifeMonths: Number(v.usefulLifeMonths), depreciationMethod: v.depreciationMethod, assetAccountId: v.assetAccountId, payFromBankAccountId: nz(v.payFromBankAccountId), notes: nz(v.notes), idempotencyKey: key,
      };
    }
    mutation.mutate(body, {
      onError: (e) => {
        let handled = false;
        for (const [path, m] of Object.entries(fieldErrors(e))) if (path in v) (setError(path as keyof Values, { message: m }), (handled = true));
        if (!handled) setServerError(message(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={asset ? t('editTitle') : t('createTitle')}
      description={asset ? undefined : t('createHint')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="asset-form" disabled={mutation.isPending}>
            {asset ? tc('actions.save') : t('register')}
          </Button>
        </>
      }
    >
      <form id="asset-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="fa-name" label={tc('fields.name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="fa-cat" label={tc('fields.category')} optionalText={t('optional')} error={err('category')}>
            {(a) => <Input {...a} {...register('category')} />}
          </Field>
          <Field id="fa-serial" label={t('serial')} optionalText={t('optional')} error={err('serialNumber')}>
            {(a) => <Input {...a} {...register('serialNumber')} />}
          </Field>
          <Field id="fa-loc" label={t('location')} optionalText={t('optional')} error={err('location')}>
            {(a) => <Input {...a} {...register('location')} />}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="fa-date" label={t('inService')} required hint={t('inServiceHint')} error={err('purchaseDate')}>
            {(a) => <Input {...a} type="date" {...register('purchaseDate')} />}
          </Field>
          <Field id="fa-cost" label={t('cost')} required error={err('purchaseCost')}>
            {(a) => <Input {...a} inputMode="decimal" className="tabular" {...register('purchaseCost')} />}
          </Field>
          <Field id="fa-salvage" label={t('salvage')} error={err('salvageValue')}>
            {(a) => <Input {...a} inputMode="decimal" className="tabular" {...register('salvageValue')} />}
          </Field>
          <Field id="fa-life" label={t('lifeMonths')} required error={err('usefulLifeMonths')}>
            {(a) => <Input {...a} inputMode="numeric" className="tabular" {...register('usefulLifeMonths')} />}
          </Field>
        </div>
        <Field id="fa-method" label={t('method')} error={err('depreciationMethod')}>
          {(a) => (
            <Select {...a} {...register('depreciationMethod')}>
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`methods.${m}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {!asset ? (
          <>
            <Field id="fa-account" label={t('assetAccount')} required hint={t('assetAccountHint')} error={err('assetAccountId')}>
              {(a) => (
                <AccountSelect id={a.id} accounts={accounts.data} filter={(x) => assetChoices.some((c) => c.id === x.id)} value={assetAccountId} onChange={(v) => setValue('assetAccountId', v, { shouldValidate: true })} ariaInvalid={a['aria-invalid']} describedBy={a['aria-describedby']} />
              )}
            </Field>
            <Field id="fa-bank" label={t('payFrom')} optionalText={t('optional')} hint={t('payFromHint')} error={err('payFromBankAccountId')}>
              {(a) => (
                <Select {...a} {...register('payFromBankAccountId')}>
                  <option value="">{t('alreadyInLedger')}</option>
                  {(banks.data ?? []).filter((b) => b.isActive).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </>
        ) : null}
        <Field id="fa-notes" label={tc('fields.notes')} optionalText={t('optional')} error={err('notes')}>
          {(a) => <Textarea {...a} rows={2} {...register('notes')} />}
        </Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------ monthly run
interface Preview {
  period: string;
  items: { assetId: string; assetNumber: string; name: string; status: 'DUE' | 'POSTED' | 'NOT_STARTED' | 'COMPLETE'; amount: string }[];
  dueCount: number;
  dueTotal: string;
}
interface RunResult {
  period: string;
  postDate: string;
  posted: number;
  skipped: number;
  failed: number;
  totalAmount: string;
  results: { assetId: string; assetNumber: string; name: string; status: 'POSTED' | 'SKIPPED' | 'FAILED'; reason?: string; amount: string }[];
}

function RunDepreciationSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.assets');
  const tc = useTranslations('bo.common');
  const money = useMoney();
  const message = useAccountingError();
  const confirm = useConfirm();
  const current = monthOf(orgToday());
  const [period, setPeriod] = useState(() => addMonthsToYm(current, -1));
  const [result, setResult] = useState<RunResult | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setPeriod(addMonthsToYm(monthOf(orgToday()), -1));
      setResult(null);
      setServerError(null);
    }
  }, [open]);

  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(period) && period <= current;
  const preview = useQuery({
    queryKey: boKey('accounting-assets', 'preview', period),
    queryFn: () => api<Preview>(`/accounting/fixed-assets/depreciation/preview?period=${period}`),
    enabled: open && valid,
  });
  const run = useApiMutation<string, RunResult>({
    resource: ['accounting-assets', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    mutationFn: (p) => api<RunResult>('/accounting/fixed-assets/depreciation/run', { method: 'POST', body: { period: p } }),
    onSuccess: (r) => setResult(r),
  });

  const go = async () => {
    if (!preview.data) return;
    if (!(await confirm({ title: t('runConfirmTitle'), body: t('runConfirmBody', { count: preview.data.dueCount, amount: money(preview.data.dueTotal), period }), confirmLabel: t('runNow') }))) return;
    setServerError(null);
    run.mutate(period, { onError: (e) => setServerError(message(e)) });
  };

  const statusLabel = (s: string) => t(`runStatus.${s}` as 'runStatus.DUE');
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t('runTitle')}
      description={t('runHint')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.close')}
          </Button>
          <Button onClick={() => void go()} disabled={!valid || !preview.data || preview.data.dueCount === 0 || run.isPending || result !== null}>
            {t('runNow')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ServerError message={serverError} />
        <Field id="dep-period" label={t('period')} hint={t('periodHint')} error={valid ? undefined : t('errors.period')}>
          {(a) => <Input {...a} type="month" value={period} max={current} onChange={(e) => (setPeriod(e.target.value), setResult(null))} className="w-auto" />}
        </Field>
        {result ? (
          <div role="status" aria-live="polite" className="space-y-2 rounded-xl border border-success/40 bg-success-soft p-4 text-sm">
            <p className="font-semibold text-success">{t('runDone', { posted: result.posted, amount: money(result.totalAmount) })}</p>
            <p className="text-muted-foreground">{t('runSummary', { skipped: result.skipped, failed: result.failed, date: result.postDate })}</p>
            {result.results.filter((r) => r.status === 'FAILED').map((r) => (
              <p key={r.assetId} className="text-danger">
                {r.assetNumber} {r.name}: {r.reason}
              </p>
            ))}
          </div>
        ) : null}
        <div aria-live="polite">
          {!valid ? null : preview.isLoading ? (
            <p className="text-sm text-muted-foreground">{tc('table.loading')}</p>
          ) : preview.error ? (
            <ServerError message={message(preview.error)} />
          ) : preview.data && preview.data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('runNothing')}</p>
          ) : preview.data ? (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full min-w-[28rem] border-collapse text-sm">
                <caption className="sr-only">{t('runTitle')}</caption>
                <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left">{t('number')}</th>
                    <th scope="col" className="px-3 py-2 text-left">{tc('fields.name')}</th>
                    <th scope="col" className="px-3 py-2 text-right">{tc('fields.amount')}</th>
                    <th scope="col" className="px-3 py-2 text-left">{tc('fields.status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {preview.data.items.map((i) => (
                    <tr key={i.assetId}>
                      <td className="px-3 py-2 font-mono text-xs">{i.assetNumber}</td>
                      <td className="px-3 py-2">{i.name}</td>
                      <td className="px-3 py-2 text-right"><Money value={i.amount} /></td>
                      <td className="px-3 py-2"><StatusBadge status={i.status === 'DUE' ? 'PENDING' : i.status === 'POSTED' ? 'POSTED' : 'CLOSED'} label={statusLabel(i.status)} /></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-border-strong font-semibold">
                  <tr>
                    <td className="px-3 py-2" colSpan={2}>{t('dueTotal')}</td>
                    <td className="px-3 py-2 text-right"><Money value={preview.data.dueTotal} /></td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : null}
        </div>
      </div>
    </FormSheet>
  );
}
