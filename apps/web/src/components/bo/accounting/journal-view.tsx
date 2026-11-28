'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle2, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, RowLink, StatusBadge, useApiMutation, useCan, useList, useListState, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { AccountSelect, fieldErrors, fromUnits, isAmount, JOURNAL_SOURCES, Money, newKey, nz, orgToday, ServerError, sourceTone, toUnits, useAccountingError, useAccounts, useDate, useMoney } from './lib';

export interface JournalLine {
  id: string;
  lineNumber: number;
  accountId: string;
  debit: string;
  credit: string;
  description: string | null;
  account?: { code: string; name: string };
}
export interface JournalEntryRow {
  id: string;
  entryNumber: string;
  entryDate: string;
  memo: string | null;
  sourceType: string;
  currencyCode: string;
  reversalOfId: string | null;
  reversedBy: { id: string; entryNumber: string } | null;
  lines: JournalLine[];
}

export const entryTotal = (e: Pick<JournalEntryRow, 'lines'>): string => fromUnits(e.lines.reduce((s, l) => s + toUnits(l.debit), 0n));

export function EntryStatus({ entry }: { entry: Pick<JournalEntryRow, 'reversalOfId' | 'reversedBy'> }) {
  const t = useTranslations('bo.accounting.journal');
  if (entry.reversedBy) return <StatusBadge status="REVERSED" label={t('status.REVERSED')} />;
  if (entry.reversalOfId) return <Badge tone="neutral">{t('status.REVERSAL')}</Badge>;
  return <StatusBadge status="POSTED" label={t('status.POSTED')} />;
}

export function SourceBadge({ source }: { source: string }) {
  const t = useTranslations('bo.accounting.sources');
  return <Badge tone={sourceTone(source)}>{t(source as 'MANUAL')}</Badge>;
}

export function JournalView() {
  const t = useTranslations('bo.accounting.journal');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const ts = useTranslations('bo.accounting.sources');
  const canCreate = useCan('journal_entry:create');
  const ls = useListState({ from: '', to: '', source: '' });
  const list = useList<JournalEntryRow>('accounting-journal', '/accounting/journal', ls.params);
  const [creating, setCreating] = useState(false);

  const cols: Column<JournalEntryRow>[] = [
    { key: 'entryNumber', header: t('number'), cell: (e) => <RowLink href={`/app/accounting/journal/${e.id}`}>{e.entryNumber}</RowLink> },
    { key: 'date', header: tc('fields.date'), cell: (e) => <span className="tabular">{fmtDate(e.entryDate)}</span> },
    { key: 'memo', header: t('memo'), hideBelow: 'md', cell: (e) => <span className="line-clamp-1">{e.memo ?? ''}</span> },
    { key: 'source', header: t('source'), hideBelow: 'sm', cell: (e) => <SourceBadge source={e.sourceType} /> },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (e) => <Money value={entryTotal(e)} currency={e.currencyCode} /> },
    { key: 'status', header: tc('fields.status'), cell: (e) => <EntryStatus entry={e} /> },
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(e) => e.id}
        rowHref={(e) => `/app/accounting/journal/${e.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('search')}
        emptyTitle={t('empty')}
        toolbar={
          <>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tc('fields.from')}
              <Input type="date" value={ls.filters.from} max={ls.filters.to || undefined} onChange={(e) => ls.setFilters({ from: e.target.value })} className="h-9 w-auto" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tc('fields.to')}
              <Input type="date" value={ls.filters.to} min={ls.filters.from || undefined} onChange={(e) => ls.setFilters({ to: e.target.value })} className="h-9 w-auto" />
            </label>
            <Select aria-label={t('source')} value={ls.filters.source} onChange={(e) => ls.setFilters({ source: e.target.value })} className="h-9 w-auto min-w-[10rem]">
              <option value="">{t('allSources')}</option>
              {JOURNAL_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {ts(s)}
                </option>
              ))}
            </Select>
          </>
        }
      />
      <JournalFormSheet open={creating} onOpenChange={setCreating} />
    </div>
  );
}

// -------------------------------------------------------------------------------------------- manual entry form
interface LineValues {
  account: string;
  debit: string;
  credit: string;
  description: string;
}
interface FormValues {
  date: string;
  memo: string;
  lines: LineValues[];
}
const blankLine = (): LineValues => ({ account: '', debit: '', credit: '', description: '' });

function JournalFormSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.journal');
  const tc = useTranslations('bo.common');
  const money = useMoney();
  const message = useAccountingError();
  const router = useRouter();
  const accounts = useAccounts();
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const amount = z.string().refine((v) => v.trim() === '' || (isAmount(v) && toUnits(v) > 0n), tc('errors.invalidAmount'));
    return z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
      memo: z.string().trim().max(500),
      lines: z
        .array(z.object({ account: z.string().min(1, tc('errors.required')), debit: amount, credit: amount, description: z.string().max(300) }).superRefine((l, ctx) => {
          const d = l.debit.trim() !== '';
          const c = l.credit.trim() !== '';
          if (d === c) ctx.addIssue({ code: 'custom', message: t('oneSide'), path: ['debit'] });
        }))
        .min(2, t('minLines')),
    });
  }, [t, tc]);

  const { register, handleSubmit, reset, control, watch, setValue, setError, formState } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { date: orgToday(), memo: '', lines: [blankLine(), blankLine()] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  useEffect(() => {
    if (open) {
      reset({ date: orgToday(), memo: '', lines: [blankLine(), blankLine()] });
      setServerError(null);
    }
  }, [open, reset]);

  const lines = watch('lines');
  const { debit, credit } = useMemo(() => {
    let d = 0n;
    let c = 0n;
    for (const l of lines ?? []) {
      if (isAmount(l.debit)) d += toUnits(l.debit);
      if (isAmount(l.credit)) c += toUnits(l.credit);
    }
    return { debit: d, credit: c };
  }, [lines]);
  const balanced = debit === credit && debit > 0n;
  const diff = debit - credit;
  const complete = (lines ?? []).length >= 2 && (lines ?? []).every((l) => l.account && (l.debit.trim() === '') !== (l.credit.trim() === '') && isAmount(l.debit || l.credit));

  const mutation = useApiMutation<Record<string, unknown>, { id: string }>({
    resource: ['accounting-journal', 'accounting-accounts', 'accounting-banks', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.posted'),
    mutationFn: (body) => api<{ id: string }>('/accounting/journal', { method: 'POST', body }),
    onSuccess: (res) => {
      onOpenChange(false);
      router.push(`/app/accounting/journal/${res.id}`);
    },
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { date: v.date, memo: nz(v.memo), lines: v.lines.map((l) => ({ account: l.account, ...(l.debit.trim() ? { debit: l.debit.trim() } : { credit: l.credit.trim() }), description: nz(l.description) })) },
      {
        onError: (e) => {
          const fe = fieldErrors(e);
          if (fe.date) setError('date', { message: fe.date });
          setServerError(message(e));
        },
      },
    );
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={t('createTitle')}
      description={t('createHint')}
      footer={
        <>
          <div className="mr-auto text-sm" aria-live="polite" role="status">
            {balanced ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-success">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t('balanced')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
                <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                {debit === 0n && credit === 0n ? t('enterAmounts') : t('outOfBalance', { amount: money(fromUnits(diff < 0n ? -diff : diff)) })}
              </span>
            )}
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="journal-form" disabled={!balanced || !complete || mutation.isPending}>
            {t('post')}
          </Button>
        </>
      }
    >
      <form id="journal-form" onSubmit={submit} noValidate className="space-y-4">
        <ServerError message={serverError} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="je-date" label={tc('fields.date')} required error={formState.errors.date?.message}>
            {(a) => <Input {...a} type="date" {...register('date')} />}
          </Field>
          <Field id="je-memo" label={t('memo')} className="sm:col-span-2" error={formState.errors.memo?.message}>
            {(a) => <Textarea {...a} rows={1} className="min-h-[44px]" {...register('memo')} />}
          </Field>
        </div>

        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[40rem] border-collapse text-sm">
            <caption className="sr-only">{t('linesCaption')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-2 text-left">{t('account')}</th>
                <th scope="col" className="px-2 py-2 text-left">{tc('fields.description')}</th>
                <th scope="col" className="w-32 px-2 py-2 text-right">{t('debit')}</th>
                <th scope="col" className="w-32 px-2 py-2 text-right">{t('credit')}</th>
                <th scope="col" className="w-10 px-1 py-2"><span className="sr-only">{tc('actions.remove')}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {fields.map((f, i) => {
                const le = formState.errors.lines?.[i];
                return (
                  <tr key={f.id} className="align-top">
                    <td className="px-2 py-2">
                      <AccountSelect
                        id={`je-acc-${i}`}
                        accounts={accounts.data}
                        filter={(a) => a.isPostable && a.isActive}
                        value={lines?.[i]?.account ?? ''}
                        onChange={(v) => setValue(`lines.${i}.account`, v, { shouldValidate: true, shouldDirty: true })}
                        ariaInvalid={!!le?.account}
                        className="h-10"
                      />
                      {le?.account ? <p role="alert" className="mt-1 text-xs text-danger">{le.account.message}</p> : null}
                    </td>
                    <td className="px-2 py-2">
                      <Input aria-label={`${tc('fields.description')} ${i + 1}`} className="h-10" {...register(`lines.${i}.description`)} />
                    </td>
                    <td className="px-2 py-2">
                      <Input aria-label={`${t('debit')} ${i + 1}`} inputMode="decimal" className="h-10 text-right tabular" aria-invalid={!!le?.debit} {...register(`lines.${i}.debit`)} />
                    </td>
                    <td className="px-2 py-2">
                      <Input aria-label={`${t('credit')} ${i + 1}`} inputMode="decimal" className="h-10 text-right tabular" aria-invalid={!!le?.credit} {...register(`lines.${i}.credit`)} />
                      {le?.debit ? <p role="alert" className="mt-1 text-xs text-danger">{le.debit.message}</p> : le?.credit ? <p role="alert" className="mt-1 text-xs text-danger">{le.credit.message}</p> : null}
                    </td>
                    <td className="px-1 py-2">
                      <Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={fields.length <= 2} aria-label={`${tc('actions.remove')} ${i + 1}`} onClick={() => remove(i)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-border-strong bg-surface-sunken/60 font-semibold">
              <tr>
                <td className="px-2 py-2.5" colSpan={2}>{tc('fields.total')}</td>
                <td className="tabular px-2 py-2.5 text-right">{money(fromUnits(debit))}</td>
                <td className="tabular px-2 py-2.5 text-right">{money(fromUnits(credit))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {formState.errors.lines?.message ? <p role="alert" className="text-xs text-danger">{formState.errors.lines.message}</p> : null}
        <Button type="button" variant="outline" size="sm" onClick={() => append(blankLine())}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('addLine')}
        </Button>
      </form>
    </FormSheet>
  );
}
