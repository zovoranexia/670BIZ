'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Ban, Download, Eye, Plus, TrendingDown, TrendingUp, Scale } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, StatCard, StatusBadge, useApiMutation, useCan, useList, useListState, useResource, useToast, type Column, type Paged } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import {
  AccountSelect, ContactPicker, downloadFile, fieldErrors, fromUnits, isPositiveAmount, Money, newKey, nz, orgToday, ReasonDialog, ServerError, toParams, toUnits, useAccountingError, useAccounts, useDate,
  useMoney, useOrgBits, type BankAccountRow,
} from './lib';

interface Txn {
  id: string;
  number: string;
  type: 'INCOME' | 'EXPENSE';
  status: 'POSTED' | 'VOID';
  transactionDate: string;
  amount: string;
  taxAmount: string;
  currencyCode: string;
  description: string | null;
  reference: string | null;
  journalEntryId: string | null;
  voidJournalEntryId: string | null;
  bankAccount: { id: string; name: string; currencyCode: string };
  account: { id: string; code: string; name: string };
  category: { id: string; name: string } | null;
  contact: { id: string; name: string } | null;
  journalEntry?: { id: string; entryNumber: string } | null;
  voidJournalEntry?: { id: string; entryNumber: string } | null;
}
type TxnPage = Paged<Txn> & { totals: { income: string; expense: string; net: string } };

interface Category {
  id: string;
  name: string;
  type: 'INCOME' | 'EXPENSE';
  isActive: boolean;
}
interface TaxRate {
  id: string;
  name: string;
  ratePercent: string;
  isActive: boolean;
}

export function TransactionsView() {
  const t = useTranslations('bo.accounting.transactions');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const money = useMoney();
  const toast = useToast();
  const message = useAccountingError();
  const canCreate = useCan('transaction:create');
  const canVoid = useCan('transaction:delete');
  const ls = useListState({ type: '', status: '', bankAccountId: '', from: '', to: '' });
  const list = useList<Txn>('accounting-transactions', '/accounting/transactions', ls.params);
  const page = list.data as TxnPage | undefined;
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<Txn | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const voidMutation = useApiMutation<{ id: string; reason: string }>({
    resource: ['accounting-transactions', 'accounting-banks', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.voided'),
    mutationFn: ({ id, reason }) => api(`/accounting/transactions/${id}/void`, { method: 'POST', body: reason ? { reason } : {} }),
    onSuccess: () => setVoiding(null),
  });

  const filterParams = { type: ls.filters.type, status: ls.filters.status, bankAccountId: ls.filters.bankAccountId, from: ls.filters.from, to: ls.filters.to, q: ls.q };
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile(`/accounting/transactions/export${toParams(filterParams)}`, `transactions-${orgToday()}.csv`);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setExporting(false);
    }
  };

  const cols: Column<Txn>[] = [
    {
      key: 'number',
      header: t('number'),
      cell: (r) => (
        <button type="button" className="font-semibold hover:text-brand-primary hover:underline" onClick={() => setViewing(r.id)}>
          {r.number}
        </button>
      ),
    },
    { key: 'date', header: tc('fields.date'), cell: (r) => <span className="tabular">{fmtDate(r.transactionDate)}</span> },
    { key: 'type', header: tc('fields.type'), hideBelow: 'sm', cell: (r) => <Badge tone={r.type === 'INCOME' ? 'success' : 'warning'}>{t(`type.${r.type}`)}</Badge> },
    {
      key: 'desc',
      header: tc('fields.description'),
      hideBelow: 'md',
      cell: (r) => (
        <div className="max-w-[18rem]">
          <p className="truncate">{r.description ?? r.category?.name ?? r.account.name}</p>
          <p className="truncate text-xs text-muted-foreground">{[r.account.code + ' ' + r.account.name, r.contact?.name].filter(Boolean).join(' / ')}</p>
        </div>
      ),
    },
    { key: 'bank', header: t('bankAccount'), hideBelow: 'lg', cell: (r) => r.bankAccount.name },
    {
      key: 'amount',
      header: tc('fields.amount'),
      align: 'right',
      cell: (r) => (
        <span className={r.status === 'VOID' ? 'text-muted-foreground line-through' : ''}>
          <span className="sr-only">{r.type === 'INCOME' ? t('type.INCOME') : t('type.EXPENSE')}: </span>
          {r.type === 'EXPENSE' ? '-' : ''}
          <Money value={r.amount} currency={r.currencyCode} />
        </span>
      ),
    },
    { key: 'status', header: tc('fields.status'), cell: (r) => <StatusBadge status={r.status} label={t(`status.${r.status}`)} /> },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('viewNamed', { number: r.number })} onClick={() => setViewing(r.id)}>
            <Eye className="h-4 w-4" aria-hidden="true" />
          </Button>
          {canVoid && r.status === 'POSTED' ? (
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
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {tc('actions.exportCsv')}
            </Button>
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
        <StatCard label={t('totalIncome')} value={page ? money(page.totals.income) : undefined} loading={list.isLoading} icon={TrendingUp} tone="success" hint={t('totalsHint')} />
        <StatCard label={t('totalExpense')} value={page ? money(page.totals.expense) : undefined} loading={list.isLoading} icon={TrendingDown} />
        <StatCard label={t('net')} value={page ? money(page.totals.net) : undefined} loading={list.isLoading} icon={Scale} tone={page && toUnits(page.totals.net) < 0n ? 'danger' : 'default'} />
      </div>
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
        emptyAction={
          canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              {t('new')}
            </Button>
          ) : undefined
        }
        toolbar={
          <>
            <Select aria-label={tc('fields.type')} value={ls.filters.type} onChange={(e) => ls.setFilters({ type: e.target.value })} className="h-9 w-auto min-w-[8rem]">
              <option value="">{t('allTypes')}</option>
              <option value="INCOME">{t('type.INCOME')}</option>
              <option value="EXPENSE">{t('type.EXPENSE')}</option>
            </Select>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[8rem]">
              <option value="">{t('allStatuses')}</option>
              <option value="POSTED">{t('status.POSTED')}</option>
              <option value="VOID">{t('status.VOID')}</option>
            </Select>
            <Select aria-label={t('bankAccount')} value={ls.filters.bankAccountId} onChange={(e) => ls.setFilters({ bankAccountId: e.target.value })} className="h-9 w-auto min-w-[10rem]">
              <option value="">{t('allBanks')}</option>
              {(banks.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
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
      <TransactionSheet open={creating} onOpenChange={setCreating} />
      <TransactionDetail id={viewing} onClose={() => setViewing(null)} />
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

// ------------------------------------------------------------------------------------------ detail sheet
function TransactionDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useTranslations('bo.accounting.transactions');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const q = useResource<Txn>('accounting-transactions', id ? `/accounting/transactions/${id}` : null);
  const x = id ? q.data : undefined;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-start justify-between gap-4 border-b border-border py-2 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
  return (
    <FormSheet open={id !== null} onOpenChange={(o) => (o ? undefined : onClose())} title={x ? x.number : t('detailTitle')} footer={<Button variant="outline" onClick={onClose}>{tc('actions.close')}</Button>}>
      {!x ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">{tc('table.loading')}</p>
      ) : (
        <dl>
          {row(tc('fields.status'), <StatusBadge status={x.status} label={t(`status.${x.status}`)} />)}
          {row(tc('fields.type'), t(`type.${x.type}`))}
          {row(tc('fields.date'), fmtDate(x.transactionDate))}
          {row(tc('fields.amount'), <Money value={x.amount} currency={x.currencyCode} />)}
          {row(tc('fields.tax'), <Money value={x.taxAmount} currency={x.currencyCode} />)}
          {row(t('bankAccount'), x.bankAccount.name)}
          {row(t('account'), `${x.account.code} ${x.account.name}`)}
          {x.category ? row(tc('fields.category'), x.category.name) : null}
          {x.contact ? row(t('contact'), x.contact.name) : null}
          {x.reference ? row(tc('fields.reference'), x.reference) : null}
          {x.description ? row(tc('fields.description'), x.description) : null}
          {x.journalEntry ? row(t('journalEntry'), <Link className="text-brand-primary hover:underline" href={`/app/accounting/journal/${x.journalEntry.id}`}>{x.journalEntry.entryNumber}</Link>) : null}
          {x.voidJournalEntry ? row(t('voidEntry'), <Link className="text-brand-primary hover:underline" href={`/app/accounting/journal/${x.voidJournalEntry.id}`}>{x.voidJournalEntry.entryNumber}</Link>) : null}
        </dl>
      )}
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------ create sheet
/** Tax carved out of a gross amount, in 4-dp units, rounded half up (preview only; the server computes the real figure). */
function previewTax(gross: string, ratePercent: string): bigint {
  const g = toUnits(gross);
  const r = toUnits(ratePercent);
  if (g <= 0n || r <= 0n) return 0n;
  const den = 100n * 10_000n + r;
  return (g * r * 2n + den) / (2n * den);
}

function TransactionSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.transactions');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const money = useMoney();
  const org = useOrgBits();
  const accounts = useAccounts();
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const categories = useResource<Category[]>('accounting-categories', '/accounting/transaction-categories');
  const taxes = useResource<TaxRate[]>('tax-rates', '/tax-rates');
  const [contact, setContact] = useState<{ id: string; name: string } | null>(null);
  const [key, setKey] = useState(newKey);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        type: z.enum(['INCOME', 'EXPENSE']),
        bankAccountId: z.string().min(1, tc('errors.required')),
        transactionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
        amount: z.string().trim().refine(isPositiveAmount, tc('errors.invalidAmount')),
        categoryId: z.string(),
        accountId: z.string(),
        taxRateId: z.string(),
        description: z.string().trim().max(500),
        reference: z.string().trim().max(100),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const blank = (): Values => ({ type: 'INCOME', bankAccountId: '', transactionDate: orgToday(), amount: '', categoryId: '', accountId: '', taxRateId: '', description: '', reference: '' });
  const { register, handleSubmit, reset, setError, setValue, watch, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank() });
  useEffect(() => {
    if (open) {
      reset(blank());
      setContact(null);
      setKey(newKey());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const type = watch('type');
  const amount = watch('amount');
  const categoryId = watch('categoryId');
  const accountId = watch('accountId');
  const taxRateId = watch('taxRateId');
  const usableBanks = (banks.data ?? []).filter((b) => b.isActive && b.currencyCode === org.baseCurrencyCode);
  const cats = (categories.data ?? []).filter((c) => c.isActive && c.type === type);
  const rates = (taxes.data ?? []).filter((r) => r.isActive);
  const rate = rates.find((r) => r.id === taxRateId);
  const taxPreview = rate && isPositiveAmount(amount) ? previewTax(amount, rate.ratePercent) : 0n;
  const wantedType = type === 'INCOME' ? 'REVENUE' : 'EXPENSE';
  const catAccount = categoryId ? (categories.data ?? []).find((c) => c.id === categoryId) : undefined;

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-transactions', 'accounting-banks', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.created'),
    mutationFn: (body) => api('/accounting/transactions', { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      {
        type: v.type, bankAccountId: v.bankAccountId, transactionDate: v.transactionDate, amount: v.amount.trim(), categoryId: nz(v.categoryId), accountId: v.categoryId ? undefined : nz(v.accountId),
        contactId: contact?.id, taxRateId: nz(v.taxRateId), description: nz(v.description), reference: nz(v.reference), idempotencyKey: key,
      },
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
          <Button type="submit" form="txn-form" disabled={mutation.isPending}>
            {t('post')}
          </Button>
        </>
      }
    >
      <form id="txn-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="tx-type" label={tc('fields.type')} required error={err('type')}>
          {(a) => (
            <Select {...a} {...register('type', { onChange: () => (setValue('categoryId', ''), setValue('accountId', '')) })}>
              <option value="INCOME">{t('type.INCOME')}</option>
              <option value="EXPENSE">{t('type.EXPENSE')}</option>
            </Select>
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="tx-bank" label={t('bankAccount')} required error={err('bankAccountId')}>
            {(a) => (
              <Select {...a} {...register('bankAccountId')}>
                <option value="">{t('selectBank')}</option>
                {usableBanks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="tx-date" label={tc('fields.date')} required error={err('transactionDate')}>
            {(a) => <Input {...a} type="date" {...register('transactionDate')} />}
          </Field>
        </div>
        <Field id="tx-amount" label={t('grossAmount')} required hint={t('grossHint')} error={err('amount')}>
          {(a) => <Input {...a} inputMode="decimal" placeholder="0.00" className="tabular" {...register('amount')} />}
        </Field>
        {cats.length > 0 ? (
          <Field id="tx-cat" label={tc('fields.category')} optionalText={t('optional')} error={err('categoryId')}>
            {(a) => (
              <Select {...a} {...register('categoryId')}>
                <option value="">{tc('fields.none')}</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {categoryId && catAccount ? (
          <p className="rounded-lg bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">{t('categoryAccountHint')}</p>
        ) : (
          <Field id="tx-account" label={t('account')} hint={t('accountHint')} error={err('accountId')}>
            {(a) => (
              <AccountSelect
                id={a.id}
                accounts={accounts.data}
                filter={(x) => x.type === wantedType && x.isPostable && x.isActive}
                value={accountId}
                onChange={(v) => setValue('accountId', v, { shouldValidate: true })}
                placeholder={t('uncategorized')}
                ariaInvalid={a['aria-invalid']}
                describedBy={a['aria-describedby']}
              />
            )}
          </Field>
        )}
        {rates.length > 0 ? (
          <Field id="tx-tax" label={tc('fields.tax')} optionalText={t('optional')} error={err('taxRateId')} hint={taxPreview > 0n ? t('taxIncluded', { amount: money(fromUnits(taxPreview)) }) : undefined}>
            {(a) => (
              <Select {...a} {...register('taxRateId')}>
                <option value="">{t('noTax')}</option>
                {rates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({Number(r.ratePercent)}%)
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <ContactPicker id="tx-contact" label={t('contact')} optionalText={t('optional')} value={contact} onChange={setContact} />
        <Field id="tx-ref" label={tc('fields.reference')} optionalText={t('optional')} error={err('reference')}>
          {(a) => <Input {...a} {...register('reference')} />}
        </Field>
        <Field id="tx-desc" label={tc('fields.description')} optionalText={t('optional')} error={err('description')}>
          {(a) => <Textarea {...a} rows={2} {...register('description')} />}
        </Field>
      </form>
    </FormSheet>
  );
}

