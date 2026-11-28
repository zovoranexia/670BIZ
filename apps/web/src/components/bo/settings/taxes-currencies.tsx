'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { DEFAULT_TIMEZONE } from '@670biz/shared';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { DataTable, FormSheet, StatusBadge, useApiMutation, useCan, useConfirm, useList, useListState, useResource, type Column } from '@/components/bo';
import { asPaged, FormError, Mono, useFormErrors, useNotifyError } from './settings2-ui';

interface Currency {
  code: string;
  name: string;
  symbol: string;
  decimals: number;
  isActive: boolean;
  isBase: boolean;
}
interface Rate {
  id: string;
  fromCode: string;
  toCode: string;
  rate: string;
  effectiveDate: string;
  source: string;
}

/** Today as `YYYY-MM-DD` in the organization timezone (business dates are not UTC dates: 00:00-09:00 in Dili is still "yesterday" in UTC). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const schema = (m: (k: 'currencyRequired' | 'fxRateInvalid' | 'dateInvalid') => string) =>
  z.object({
    fromCode: z.string().min(1, m('currencyRequired')),
    toCode: z.string().min(1, m('currencyRequired')),
    rate: z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,8})?$/, m('fxRateInvalid'))
      .refine((v) => Number(v) > 0, m('fxRateInvalid')),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, m('dateInvalid')),
  });
type FormValues = z.infer<ReturnType<typeof schema>>;

function RateSheet({ open, onOpenChange, currencies, base }: { open: boolean; onOpenChange: (o: boolean) => void; currencies: Currency[]; base: string | undefined }) {
  const t = useTranslations('bo.settings.taxes');
  const tc = useTranslations('bo.common');
  const baseId = useId();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<FormValues>({ resolver: zodResolver(schema((k) => t(`errors.${k}`))), defaultValues: { fromCode: '', toCode: '', rate: '', effectiveDate: today() } });
  const applyError = useFormErrors(form, { RATE_EXISTS: t('codes.RATE_EXISTS'), SAME_CURRENCY: t('codes.SAME_CURRENCY'), INVALID_CURRENCY: t('codes.INVALID_CURRENCY') });

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    form.reset({ fromCode: '', toCode: base ?? '', rate: '', effectiveDate: today() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useApiMutation<FormValues>({
    resource: 'exchangerates',
    silentError: true,
    successMessage: tc('toast.created'),
    mutationFn: (v) => api('/exchange-rates', { method: 'POST', body: { fromCode: v.fromCode, toCode: v.toCode, rate: v.rate.trim(), effectiveDate: v.effectiveDate } }),
    onSuccess: () => onOpenChange(false),
  });
  const errors = form.formState.errors;
  const options = currencies.filter((c) => c.isActive);
  const picker = (name: 'fromCode' | 'toCode', label: string) => (
    <Field id={`${baseId}-${name}`} label={label} required error={errors[name]?.message}>
      {(aria) => (
        <Select {...aria} {...form.register(name)}>
          <option value="">{t('currencies.rateForm.choose')}</option>
          {options.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} - {c.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => !save.isPending && onOpenChange(o)}
      title={t('currencies.rateForm.title')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="fxrate-form" disabled={save.isPending}>
            {t('currencies.rateForm.submit')}
          </Button>
        </>
      }
    >
      <form
        id="fxrate-form"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit((v) => {
          setFormError(null);
          save.mutate(v, { onError: (e) => setFormError(applyError(e)) });
        })}
      >
        <FormError message={formError} />
        <div className="grid gap-4 sm:grid-cols-2">
          {picker('fromCode', t('currencies.rateForm.from'))}
          {picker('toCode', t('currencies.rateForm.to'))}
        </div>
        <Field id={`${baseId}-rate`} label={t('currencies.rateForm.rate')} hint={t('currencies.rateForm.rateHint')} required error={errors.rate?.message}>
          {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" className="tabular" {...form.register('rate')} />}
        </Field>
        <Field id={`${baseId}-date`} label={t('currencies.rateForm.date')} required error={errors.effectiveDate?.message}>
          {(aria) => <Input {...aria} type="date" {...form.register('effectiveDate')} />}
        </Field>
      </form>
    </FormSheet>
  );
}

export function CurrenciesTab() {
  const t = useTranslations('bo.settings.taxes');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('currency:manage');
  const cur = useResource<Currency[]>('currencies', '/currencies');
  const ls = useListState({ fromCode: '', toCode: '' }, 25);
  const rates = useList<Rate>('exchangerates', '/exchange-rates', ls.params);
  const [creating, setCreating] = useState(false);
  const notify = useNotifyError();
  const remove = useApiMutation<string>({ resource: 'exchangerates', silentError: true, mutationFn: (id) => api(`/exchange-rates/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const base = cur.data?.find((c) => c.isBase)?.code;
  const nf = new Intl.NumberFormat(locale === 'tet' ? 'pt-PT' : locale, { maximumFractionDigits: 8 });

  const currencyColumns: Column<Currency>[] = [
    { key: 'code', header: t('currencies.columns.code'), cell: (c) => <Mono>{c.code}</Mono> },
    {
      key: 'name',
      header: t('currencies.columns.name'),
      cell: (c) => (
        <span className="font-semibold">
          {c.name} {c.isBase ? <Badge tone="brand" className="ml-1.5">{t('currencies.base')}</Badge> : null}
        </span>
      ),
    },
    { key: 'symbol', header: t('currencies.columns.symbol'), cell: (c) => c.symbol, hideBelow: 'sm' },
    { key: 'decimals', header: t('currencies.columns.decimals'), cell: (c) => <span className="tabular">{c.decimals}</span>, align: 'right', hideBelow: 'sm' },
    { key: 'status', header: t('currencies.columns.status'), cell: (c) => <StatusBadge status={c.isActive ? 'ACTIVE' : 'INACTIVE'} label={c.isActive ? t('currencies.active') : t('currencies.inactive')} /> },
  ];

  const rateColumns: Column<Rate>[] = [
    {
      key: 'pair',
      header: t('currencies.rateColumns.pair'),
      cell: (r) => (
        <span className="font-semibold">
          <Mono>{r.fromCode}</Mono> <span aria-hidden="true">→</span>
          <span className="sr-only">/</span> <Mono>{r.toCode}</Mono>
        </span>
      ),
    },
    { key: 'rate', header: t('currencies.rateColumns.rate'), cell: (r) => <span className="tabular">{nf.format(Number(r.rate))}</span>, align: 'right' },
    { key: 'date', header: t('currencies.rateColumns.date'), cell: (r) => formatDate(r.effectiveDate, locale) },
    { key: 'source', header: t('currencies.rateColumns.source'), cell: (r) => <span className="text-muted-foreground">{r.source}</span>, hideBelow: 'md' },
    {
      key: 'actions',
      header: t('currencies.rateColumns.actions'),
      align: 'right',
      cell: (r) =>
        canManage ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-danger hover:text-danger"
            aria-label={`${tc('actions.delete')}: ${r.fromCode} → ${r.toCode}`}
            onClick={async () => {
              if (await confirm({ danger: true, title: t('currencies.deleteRate.title'), body: t('currencies.deleteRate.body', { from: r.fromCode, to: r.toCode, date: formatDate(r.effectiveDate, locale) }) })) remove.mutate(r.id, { onError: notify });
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null,
    },
  ];

  const add = canManage ? (
    <Button onClick={() => setCreating(true)}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('currencies.newRate')}
    </Button>
  ) : null;

  const pairSelect = (key: 'fromCode' | 'toCode', label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <Select value={String(ls.filters[key] ?? '')} onChange={(e) => ls.setFilters({ [key]: e.target.value })} className="h-9 w-auto min-w-[7rem]">
        <option value="">{tc('fields.all')}</option>
        {(cur.data ?? []).map((c) => (
          <option key={c.code} value={c.code}>
            {c.code}
          </option>
        ))}
      </Select>
    </label>
  );

  return (
    <div className="space-y-8">
      <section aria-labelledby="cur-cat">
        <h2 id="cur-cat" className="font-display text-lg font-bold">
          {t('currencies.catalogueTitle')}
        </h2>
        <p className="mb-3 mt-1 text-sm text-muted-foreground">{t('currencies.catalogueNote')}</p>
        <DataTable caption={t('currencies.caption')} columns={currencyColumns} data={asPaged(cur.data)} loading={cur.isLoading} fetching={cur.isFetching} error={cur.error} onRetry={() => void cur.refetch()} rowKey={(c) => c.code} onPage={() => undefined} />
      </section>

      <section aria-labelledby="cur-rates">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="cur-rates" className="font-display text-lg font-bold">
              {t('currencies.ratesTitle')}
            </h2>
            <p className="mb-3 mt-1 text-sm text-muted-foreground">{t('currencies.ratesNote')}</p>
          </div>
          {add}
        </div>
        <DataTable
          caption={t('currencies.ratesCaption')}
          columns={rateColumns}
          data={rates.data}
          loading={rates.isLoading}
          fetching={rates.isFetching}
          error={rates.error}
          onRetry={() => void rates.refetch()}
          rowKey={(r) => r.id}
          onPage={ls.setPage}
          onPageSize={ls.setPageSize}
          emptyTitle={t('currencies.ratesEmptyTitle')}
          emptyBody={t('currencies.ratesEmptyBody')}
          toolbar={
            <>
              {pairSelect('fromCode', t('currencies.filterFrom'))}
              {pairSelect('toCode', t('currencies.filterTo'))}
            </>
          }
        />
      </section>
      <RateSheet open={creating} onOpenChange={setCreating} currencies={cur.data ?? []} base={base} />
    </div>
  );
}
