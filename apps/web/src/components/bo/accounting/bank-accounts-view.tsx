'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Banknote, Landmark, Pencil, Plus, Wallet } from 'lucide-react';
import { z } from 'zod';
import { DataTable, ErrorState, FormSheet, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { SourceBadge } from './journal-view';
import { fieldErrors, fromUnits, isAmount, Money, nz, orgToday, SectionCard, ServerError, toUnits, useAccountingError, useDate, useMoney, useOrgBits, type BankAccountRow } from './lib';

const BANK_TYPES = ['BANK', 'CASH', 'MOBILE_WALLET', 'CARD'] as const;

export function BankAccountsView() {
  const t = useTranslations('bo.accounting.banks');
  const tc = useTranslations('bo.common');
  const canCreate = useCan('bank_account:create');
  const org = useOrgBits();
  const money = useMoney();
  const q = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);

  const rows = useMemo(() => (q.data ?? []).filter((b) => !search.trim() || `${b.name} ${b.bankName ?? ''} ${b.accountNumber ?? ''}`.toLowerCase().includes(search.trim().toLowerCase())), [q.data, search]);
  // Only base-currency balances can be added together.
  const total = useMemo(() => (q.data ?? []).filter((b) => b.isActive && b.currencyCode === org.baseCurrencyCode).reduce((s, b) => s + toUnits(b.balance), 0n), [q.data, org.baseCurrencyCode]);

  const cols: Column<BankAccountRow>[] = [
    { key: 'name', header: tc('fields.name'), cell: (b) => <RowLink href={`/app/accounting/bank-accounts/${b.id}`}>{b.name}</RowLink> },
    { key: 'type', header: tc('fields.type'), hideBelow: 'sm', cell: (b) => t(`types.${b.type}`) },
    { key: 'bank', header: t('bankName'), hideBelow: 'md', cell: (b) => [b.bankName, b.accountNumber].filter(Boolean).join(' / ') },
    { key: 'currency', header: t('currency'), hideBelow: 'sm', cell: (b) => <span className="tabular">{b.currencyCode}</span> },
    { key: 'balance', header: tc('fields.balance'), align: 'right', cell: (b) => <Money value={b.balance} currency={b.currencyCode} /> },
    { key: 'status', header: tc('fields.status'), hideBelow: 'sm', cell: (b) => <StatusBadge status={b.isActive ? 'ACTIVE' : 'INACTIVE'} label={b.isActive ? tc('fields.active') : tc('fields.inactive')} /> },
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
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard label={t('totalBalance')} value={q.data ? money(fromUnits(total)) : undefined} loading={q.isLoading} icon={Landmark} hint={t('totalHint')} />
        <StatCard label={t('accountsCount')} value={q.data ? String(q.data.filter((b) => b.isActive).length) : undefined} loading={q.isLoading} icon={Wallet} />
      </div>
      <DataTable
        caption={t('title')}
        columns={cols}
        data={q.data ? { items: rows, meta: { page: 1, pageSize: Math.max(rows.length, 1), total: rows.length, totalPages: 1 } } : undefined}
        loading={q.isLoading}
        fetching={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(b) => b.id}
        rowHref={(b) => `/app/accounting/bank-accounts/${b.id}`}
        onPage={() => undefined}
        search={search}
        onSearch={setSearch}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
      />
      <BankCreateSheet open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function BankCreateSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.banks');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const org = useOrgBits();
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(120),
        type: z.enum(BANK_TYPES),
        bankName: z.string().trim().max(120),
        accountNumber: z.string().trim().max(60),
        currencyCode: z.string().trim().length(3, t('errors.currency')),
        openingBalance: z.string().trim().refine((v) => v === '' || isAmount(v), tc('errors.invalidAmount')),
        openingBalanceDate: z.string(),
      }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const blank = (): Values => ({ name: '', type: 'BANK', bankName: '', accountNumber: '', currencyCode: org.baseCurrencyCode, openingBalance: '', openingBalanceDate: orgToday() });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank() });
  useEffect(() => {
    if (open) {
      reset(blank());
      setServerError(null);
    }
  }, [open, org.baseCurrencyCode]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-banks', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: tc('toast.created'),
    mutationFn: (body) => api('/accounting/bank-accounts', { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { name: v.name, type: v.type, bankName: nz(v.bankName), accountNumber: nz(v.accountNumber), currencyCode: v.currencyCode.toUpperCase(), openingBalance: v.openingBalance.trim() || '0', openingBalanceDate: v.openingBalanceDate || undefined },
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
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="bank-form" disabled={mutation.isPending}>
            {tc('actions.create')}
          </Button>
        </>
      }
    >
      <form id="bank-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="bk-name" label={tc('fields.name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="bk-type" label={tc('fields.type')} error={err('type')}>
            {(a) => (
              <Select {...a} {...register('type')}>
                {BANK_TYPES.map((ty) => (
                  <option key={ty} value={ty}>
                    {t(`types.${ty}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="bk-cur" label={t('currency')} error={err('currencyCode')} hint={t('currencyHint')}>
            {(a) => <Input {...a} maxLength={3} className="uppercase" {...register('currencyCode')} />}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="bk-bank" label={t('bankName')} error={err('bankName')}>
            {(a) => <Input {...a} {...register('bankName')} />}
          </Field>
          <Field id="bk-num" label={t('accountNumber')} error={err('accountNumber')}>
            {(a) => <Input {...a} {...register('accountNumber')} />}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="bk-open" label={t('openingBalance')} hint={t('openingHint')} error={err('openingBalance')}>
            {(a) => <Input {...a} inputMode="decimal" placeholder="0.00" className="tabular" {...register('openingBalance')} />}
          </Field>
          <Field id="bk-open-date" label={t('openingDate')} error={err('openingBalanceDate')}>
            {(a) => <Input {...a} type="date" {...register('openingBalanceDate')} />}
          </Field>
        </div>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------ detail
interface BankDetail extends BankAccountRow {
  lineCount: number;
  account: { id: string; code: string; name: string };
  recentLines: { id: string; entryId: string; entryNumber: string; date: string; source: string; memo: string | null; debit: string; credit: string }[];
}

export function BankAccountView({ id }: { id: string }) {
  const t = useTranslations('bo.accounting.banks');
  const tj = useTranslations('bo.accounting.journal');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const canUpdate = useCan('bank_account:update');
  const q = useResource<BankDetail>('accounting-banks', `/accounting/bank-accounts/${id}`);
  const [editing, setEditing] = useState(false);

  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const b = q.data;
  if (!b) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label={tc('table.loading')}>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Link href="/app/accounting/bank-accounts" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t('backToList')}
      </Link>
      <PageHeader
        title={b.name}
        subtitle={[t(`types.${b.type}`), b.bankName, b.accountNumber].filter(Boolean).join(' / ')}
        actions={
          <>
            <StatusBadge status={b.isActive ? 'ACTIVE' : 'INACTIVE'} label={b.isActive ? tc('fields.active') : tc('fields.inactive')} />
            {canUpdate ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <BalanceStat label={t('liveBalance')} value={b.balance} currency={b.currencyCode} />
        <StatCard label={t('ledgerAccount')} value={`${b.account.code} ${b.account.name}`} icon={Banknote} />
        <StatCard label={t('ledgerLines')} value={String(b.lineCount)} icon={Wallet} />
      </div>
      <SectionCard title={t('recentLines')}>
        {b.recentLines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noLines')}</p>
        ) : (
          <div className="-mx-4 overflow-x-auto">
            <table className="w-full min-w-[34rem] border-collapse text-sm">
              <caption className="sr-only">{t('recentLines')}</caption>
              <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left">{tc('fields.date')}</th>
                  <th scope="col" className="px-4 py-2 text-left">{tj('number')}</th>
                  <th scope="col" className="px-4 py-2 text-left">{tj('source')}</th>
                  <th scope="col" className="px-4 py-2 text-left">{tj('memo')}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t('moneyIn')}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t('moneyOut')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {b.recentLines.map((l) => (
                  <tr key={l.id}>
                    <td className="tabular px-4 py-2">{fmtDate(l.date)}</td>
                    <td className="px-4 py-2">
                      <RowLink href={`/app/accounting/journal/${l.entryId}`}>{l.entryNumber}</RowLink>
                    </td>
                    <td className="px-4 py-2"><SourceBadge source={l.source} /></td>
                    <td className="px-4 py-2 text-muted-foreground">{l.memo ?? ''}</td>
                    <td className="px-4 py-2 text-right">{toUnits(l.debit) !== 0n ? <Money value={l.debit} currency={b.currencyCode} /> : ''}</td>
                    <td className="px-4 py-2 text-right">{toUnits(l.credit) !== 0n ? <Money value={l.credit} currency={b.currencyCode} /> : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
      <BankEditSheet bank={b} open={editing} onOpenChange={setEditing} />
    </div>
  );
}

function BalanceStat({ label, value, currency }: { label: string; value: string; currency: string }) {
  const money = useMoney(currency);
  return <StatCard label={label} value={money(value)} tone={toUnits(value) < 0n ? 'danger' : 'default'} icon={Landmark} />;
}

function BankEditSheet({ bank, open, onOpenChange }: { bank: BankDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.banks');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(() => z.object({ name: z.string().trim().min(1, tc('errors.required')).max(120), bankName: z.string().trim().max(120), accountNumber: z.string().trim().max(60), notes: z.string().trim().max(500), isActive: z.boolean() }), [tc]);
  type Values = z.infer<typeof schema>;
  const toValues = (): Values => ({ name: bank.name, bankName: bank.bankName ?? '', accountNumber: bank.accountNumber ?? '', notes: bank.notes ?? '', isActive: bank.isActive });
  const { register, handleSubmit, reset, control, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues() });
  useEffect(() => {
    if (open) {
      reset(toValues());
      setServerError(null);
    }
  }, [open, bank.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-banks', 'accounting-accounts'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (body) => api(`/accounting/bank-accounts/${bank.id}`, { method: 'PATCH', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate({ name: v.name, bankName: nz(v.bankName) ?? null, accountNumber: nz(v.accountNumber) ?? null, notes: nz(v.notes) ?? null, isActive: v.isActive }, { onError: (e) => setServerError(message(e)) });
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('editTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="bank-edit-form" disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="bank-edit-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="be-name" label={tc('fields.name')} required error={formState.errors.name?.message}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <Field id="be-bank" label={t('bankName')}>
          {(a) => <Input {...a} {...register('bankName')} />}
        </Field>
        <Field id="be-num" label={t('accountNumber')}>
          {(a) => <Input {...a} {...register('accountNumber')} />}
        </Field>
        <Field id="be-notes" label={tc('fields.notes')}>
          {(a) => <Textarea {...a} rows={3} {...register('notes')} />}
        </Field>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
          <label htmlFor="be-active" className="text-sm font-medium">
            {tc('fields.active')}
          </label>
          <Controller control={control} name="isActive" render={({ field }) => <Switch id="be-active" checked={field.value} onCheckedChange={field.onChange} />} />
        </div>
      </form>
    </FormSheet>
  );
}

