'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Ban, Plus } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, StatusBadge, useApiMutation, useCan, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { fieldErrors, isAmount, isPositiveAmount, Money, newKey, nz, orgToday, ReasonDialog, ServerError, toUnits, useAccountingError, useDate, useOrgBits, type BankAccountRow } from './lib';

interface Transfer {
  id: string;
  number: string;
  transferDate: string;
  amount: string;
  feeAmount: string;
  reference: string | null;
  description: string | null;
  journalEntryId: string | null;
  status: 'POSTED' | 'VOID';
  fromAccount: { id: string; name: string; currencyCode: string };
  toAccount: { id: string; name: string; currencyCode: string };
}

export function TransfersView() {
  const t = useTranslations('bo.accounting.transfers');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const message = useAccountingError();
  const canCreate = useCan('transfer:create');
  const canVoid = useCan('journal_entry:reverse');
  const ls = useListState({ bankAccountId: '', status: '', from: '', to: '' });
  const list = useList<Transfer>('accounting-transfers', '/accounting/transfers', ls.params);
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<Transfer | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);

  const voidMutation = useApiMutation<{ id: string; reason: string }>({
    resource: ['accounting-transfers', 'accounting-banks', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.voided'),
    mutationFn: ({ id, reason }) => api(`/accounting/transfers/${id}/void`, { method: 'POST', body: reason ? { reason } : {} }),
    onSuccess: () => setVoiding(null),
  });

  const cols: Column<Transfer>[] = [
    { key: 'number', header: t('number'), cell: (r) => <span className="font-semibold">{r.number}</span> },
    { key: 'date', header: tc('fields.date'), cell: (r) => <span className="tabular">{fmtDate(r.transferDate)}</span> },
    {
      key: 'route',
      header: t('route'),
      cell: (r) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {r.fromAccount.name}
          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-label={t('to')} />
          {r.toAccount.name}
        </span>
      ),
    },
    { key: 'amount', header: tc('fields.amount'), align: 'right', cell: (r) => <Money value={r.amount} currency={r.fromAccount.currencyCode} className={r.status === 'VOID' ? 'line-through text-muted-foreground' : ''} /> },
    { key: 'fee', header: t('fee'), align: 'right', hideBelow: 'md', cell: (r) => (toUnits(r.feeAmount) !== 0n ? <Money value={r.feeAmount} currency={r.fromAccount.currencyCode} /> : '') },
    { key: 'ref', header: tc('fields.reference'), hideBelow: 'lg', cell: (r) => r.reference ?? '' },
    { key: 'status', header: tc('fields.status'), cell: (r) => <StatusBadge status={r.status} label={t(`status.${r.status}`)} /> },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (r) =>
        canVoid && r.status === 'POSTED' ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-danger"
            aria-label={t('voidNamed', { number: r.number })}
            onClick={() => {
              setVoidError(null);
              setVoiding(r);
            }}
          >
            <Ban className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null,
    },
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
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('search')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('account')} value={ls.filters.bankAccountId} onChange={(e) => ls.setFilters({ bankAccountId: e.target.value })} className="h-9 w-auto min-w-[10rem]">
              <option value="">{t('allAccounts')}</option>
              {(banks.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[8rem]">
              <option value="">{t('allStatuses')}</option>
              <option value="POSTED">{t('status.POSTED')}</option>
              <option value="VOID">{t('status.VOID')}</option>
            </Select>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tc('fields.from')}
              <Input type="date" value={ls.filters.from} max={ls.filters.to || undefined} onChange={(e) => ls.setFilters({ from: e.target.value })} className="h-9 w-auto" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tc('fields.to')}
              <Input type="date" value={ls.filters.to} min={ls.filters.from || undefined} onChange={(e) => ls.setFilters({ to: e.target.value })} className="h-9 w-auto" />
            </label>
          </>
        }
      />
      <TransferSheet open={creating} onOpenChange={setCreating} />
      <ReasonDialog
        open={voiding !== null}
        onOpenChange={(o) => (o ? undefined : setVoiding(null))}
        title={t('voidTitle', { number: voiding?.number ?? '' })}
        body={t('voidBody')}
        confirmLabel={tc('actions.void')}
        pending={voidMutation.isPending}
        error={voidError}
        onConfirm={(reason) => {
          if (!voiding) return;
          setVoidError(null);
          voidMutation.mutate({ id: voiding.id, reason }, { onError: (e) => setVoidError(message(e)) });
        }}
      />
    </div>
  );
}

function TransferSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.transfers');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const org = useOrgBits();
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [key, setKey] = useState(newKey);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z
        .object({
          fromBankAccountId: z.string().min(1, tc('errors.required')),
          toBankAccountId: z.string().min(1, tc('errors.required')),
          transferDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
          amount: z.string().trim().refine(isPositiveAmount, tc('errors.invalidAmount')),
          feeAmount: z.string().trim().refine((v) => v === '' || isAmount(v), tc('errors.invalidAmount')),
          reference: z.string().trim().max(100),
          description: z.string().trim().max(500),
        })
        .refine((v) => !v.fromBankAccountId || v.fromBankAccountId !== v.toBankAccountId, { message: t('errors.sameAccount'), path: ['toBankAccountId'] }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const blank = (): Values => ({ fromBankAccountId: '', toBankAccountId: '', transferDate: orgToday(), amount: '', feeAmount: '', reference: '', description: '' });
  const { register, handleSubmit, reset, setError, watch, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank() });
  useEffect(() => {
    if (open) {
      reset(blank());
      setKey(newKey());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromId = watch('fromBankAccountId');
  const toId = watch('toBankAccountId');
  const usable = (banks.data ?? []).filter((b) => b.isActive);
  const from = usable.find((b) => b.id === fromId);
  const to = usable.find((b) => b.id === toId);
  const mismatch = !!from && !!to && from.currencyCode !== to.currencyCode;
  const foreign = !!from && from.currencyCode !== org.baseCurrencyCode;

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-transfers', 'accounting-banks', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.created'),
    mutationFn: (body) => api('/accounting/transfers', { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { fromBankAccountId: v.fromBankAccountId, toBankAccountId: v.toBankAccountId, transferDate: v.transferDate, amount: v.amount.trim(), feeAmount: nz(v.feeAmount), reference: nz(v.reference), description: nz(v.description), idempotencyKey: key },
      {
        onError: (e) => {
          let handled = false;
          for (const [path, m] of Object.entries(fieldErrors(e))) if (path in v) (setError(path as keyof Values, { message: m }), (handled = true));
          if (!handled) setServerError(message(e));
        },
      },
    );
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;
  const option = (b: BankAccountRow) => (
    <option key={b.id} value={b.id}>
      {b.name} ({b.currencyCode})
    </option>
  );

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('createTitle')}
      description={t('createHint')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="transfer-form" disabled={mutation.isPending || mismatch}>
            {t('post')}
          </Button>
        </>
      }
    >
      <form id="transfer-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="tf-from" label={t('from')} required error={err('fromBankAccountId')}>
          {(a) => (
            <Select {...a} {...register('fromBankAccountId')}>
              <option value="">{t('selectAccount')}</option>
              {usable.map(option)}
            </Select>
          )}
        </Field>
        <Field id="tf-to" label={t('toAccount')} required error={err('toBankAccountId')}>
          {(a) => (
            <Select {...a} {...register('toBankAccountId')}>
              <option value="">{t('selectAccount')}</option>
              {usable.filter((b) => b.id !== fromId).map(option)}
            </Select>
          )}
        </Field>
        {mismatch ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {t('errors.currencyMismatch', { from: from!.currencyCode, to: to!.currencyCode })}
          </p>
        ) : null}
        {foreign && !mismatch ? <p role="status" className="rounded-lg bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">{t('errors.foreign', { currency: org.baseCurrencyCode })}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="tf-amount" label={tc('fields.amount')} required error={err('amount')}>
            {(a) => <Input {...a} inputMode="decimal" placeholder="0.00" className="tabular" {...register('amount')} />}
          </Field>
          <Field id="tf-date" label={tc('fields.date')} required error={err('transferDate')}>
            {(a) => <Input {...a} type="date" {...register('transferDate')} />}
          </Field>
        </div>
        <Field id="tf-fee" label={t('fee')} optionalText={t('optional')} hint={t('feeHint')} error={err('feeAmount')}>
          {(a) => <Input {...a} inputMode="decimal" placeholder="0.00" className="tabular" {...register('feeAmount')} />}
        </Field>
        <Field id="tf-ref" label={tc('fields.reference')} optionalText={t('optional')} error={err('reference')}>
          {(a) => <Input {...a} {...register('reference')} />}
        </Field>
        <Field id="tf-desc" label={tc('fields.description')} optionalText={t('optional')} error={err('description')}>
          {(a) => <Textarea {...a} rows={2} {...register('description')} />}
        </Field>
      </form>
    </FormSheet>
  );
}
