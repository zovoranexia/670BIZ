'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Building2, LogOut, Pencil, Trash2, TrendingDown } from 'lucide-react';
import { z } from 'zod';
import { ErrorState, FormSheet, PageHeader, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { AssetSheet, type FixedAsset } from './fixed-assets-view';
import { AccountSelect, fromUnits, isAmount, Money, nz, orgToday, SectionCard, ServerError, toUnits, useAccountingError, useAccounts, useDate, useMoney, type BankAccountRow } from './lib';

interface Detail extends FixedAsset {
  accounts: { asset: { code: string; name: string } | null; accumulated: { code: string; name: string } | null; expense: { code: string; name: string } | null };
  schedule: { n: number; period: string; periodDate: string; amount: string; accumulated: string; bookValue: string; posted: boolean; postedAmount: string | null; journalEntry: { id: string; entryNumber: string } | null }[];
}

export function FixedAssetView({ id }: { id: string }) {
  const t = useTranslations('bo.accounting.assets');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const money = useMoney();
  const router = useRouter();
  const confirm = useConfirm();
  const message = useAccountingError();
  const canUpdate = useCan('fixed_asset:update');
  const canDelete = useCan('fixed_asset:delete');
  const q = useResource<Detail>('accounting-assets', `/accounting/fixed-assets/${id}`);
  const [editing, setEditing] = useState(false);
  const [disposing, setDisposing] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useApiMutation<void>({
    resource: ['accounting-assets', 'accounting-accounts', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: tc('toast.deleted'),
    mutationFn: () => api(`/accounting/fixed-assets/${id}`, { method: 'DELETE' }),
    onSuccess: () => router.push('/app/accounting/fixed-assets'),
  });

  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const a = q.data;
  if (!a) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label={tc('table.loading')}>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const posted = a.schedule.filter((r) => r.posted).length;
  const disposed = a.status === 'DISPOSED';

  const dl = (label: string, value: React.ReactNode) => (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium">{value || '-'}</dd>
    </div>
  );

  return (
    <div className="space-y-5">
      <Link href="/app/accounting/fixed-assets" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t('backToList')}
      </Link>
      <PageHeader
        title={a.name}
        subtitle={a.assetNumber}
        actions={
          <>
            <StatusBadge status={a.status === 'FULLY_DEPRECIATED' ? 'COMPLETED' : disposed ? 'CLOSED' : 'ACTIVE'} label={t(`status.${a.status}`)} />
            {canUpdate && !disposed ? (
              <>
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.edit')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDisposing(true)}>
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  {t('dispose')}
                </Button>
              </>
            ) : null}
            {canDelete && !disposed && posted === 0 ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-danger"
                onClick={async () => {
                  if (!(await confirm({ danger: true, body: t('deleteBody', { name: a.name }) }))) return;
                  setDeleteError(null);
                  remove.mutate(undefined, { onError: (e) => setDeleteError(message(e)) });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />
      <ServerError message={deleteError} />
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label={t('cost')} value={money(a.purchaseCost)} icon={Building2} />
        <StatCard label={t('accumulated')} value={money(a.accumulatedDepreciation)} icon={TrendingDown} hint={t('periodsPosted', { posted, total: a.schedule.length })} />
        <StatCard label={t('bookValue')} value={money(a.bookValue)} icon={Building2} />
      </div>

      <SectionCard title={t('details')}>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {dl(tc('fields.category'), a.category)}
          {dl(t('serial'), a.serialNumber)}
          {dl(t('location'), a.location)}
          {dl(t('inService'), fmtDate(a.purchaseDate))}
          {dl(t('salvage'), money(a.salvageValue))}
          {dl(t('lifeMonths'), String(a.usefulLifeMonths))}
          {dl(t('method'), t(`methods.${a.depreciationMethod}`))}
          {dl(t('depreciableBase'), money(a.depreciableBase))}
          {dl(t('assetAccount'), a.accounts.asset ? `${a.accounts.asset.code} ${a.accounts.asset.name}` : '')}
          {dl(t('accumAccount'), a.accounts.accumulated ? `${a.accounts.accumulated.code} ${a.accounts.accumulated.name}` : '')}
          {dl(t('expenseAccount'), a.accounts.expense ? `${a.accounts.expense.code} ${a.accounts.expense.name}` : '')}
          {disposed ? dl(t('disposedOn'), `${fmtDate(a.disposedAt)} / ${money(a.disposalAmount ?? '0')}`) : null}
        </dl>
        {a.notes ? <p className="mt-4 text-sm text-muted-foreground">{a.notes}</p> : null}
      </SectionCard>

      <SectionCard title={t('schedule')}>
        <div className="-mx-4 max-h-[32rem] overflow-auto">
          <table className="w-full min-w-[36rem] border-collapse text-sm">
            <caption className="sr-only">{t('schedule')}</caption>
            <thead className="sticky top-0 bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 text-left">#</th>
                <th scope="col" className="px-4 py-2 text-left">{t('period')}</th>
                <th scope="col" className="px-4 py-2 text-right">{t('depreciation')}</th>
                <th scope="col" className="px-4 py-2 text-right">{t('accumulated')}</th>
                <th scope="col" className="px-4 py-2 text-right">{t('bookValue')}</th>
                <th scope="col" className="px-4 py-2 text-left">{tc('fields.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {a.schedule.map((r) => (
                <tr key={r.n} className={r.posted ? '' : 'text-muted-foreground'}>
                  <td className="tabular px-4 py-1.5">{r.n}</td>
                  <td className="tabular px-4 py-1.5">{r.period}</td>
                  <td className="px-4 py-1.5 text-right"><Money value={r.amount} /></td>
                  <td className="px-4 py-1.5 text-right"><Money value={r.accumulated} /></td>
                  <td className="px-4 py-1.5 text-right"><Money value={r.bookValue} /></td>
                  <td className="px-4 py-1.5">
                    {r.posted ? (
                      r.journalEntry ? (
                        <Link href={`/app/accounting/journal/${r.journalEntry.id}`} className="font-medium text-brand-primary hover:underline">
                          {t('postedAs', { number: r.journalEntry.entryNumber })}
                        </Link>
                      ) : (
                        t('scheduleStatus.POSTED')
                      )
                    ) : (
                      t('scheduleStatus.PENDING')
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <AssetSheet asset={a} open={editing} onOpenChange={setEditing} />
      <DisposeSheet asset={a} open={disposing} onOpenChange={setDisposing} />
    </div>
  );
}

function DisposeSheet({ asset, open, onOpenChange }: { asset: Detail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.assets');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const money = useMoney();
  const accounts = useAccounts();
  const banks = useResource<BankAccountRow[]>('accounting-banks', '/accounting/bank-accounts');
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z
        .object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
          proceeds: z.string().trim().refine((v) => v === '' || isAmount(v), tc('errors.invalidAmount')),
          bankAccountId: z.string(),
          gainLossAccountId: z.string(),
          reason: z.string().trim().max(300),
        })
        .superRefine((v, ctx) => {
          if (toUnits(v.proceeds) > 0n && !v.bankAccountId) ctx.addIssue({ code: 'custom', path: ['bankAccountId'], message: tc('errors.required') });
          if (v.date < asset.purchaseDate.slice(0, 10)) ctx.addIssue({ code: 'custom', path: ['date'], message: t('errors.beforePurchase') });
        }),
    [t, tc, asset.purchaseDate],
  );
  type Values = z.infer<typeof schema>;
  const blank = (): Values => ({ date: orgToday(), proceeds: '', bankAccountId: '', gainLossAccountId: '', reason: '' });
  const { register, handleSubmit, reset, setValue, watch, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank() });
  useEffect(() => {
    if (open) {
      reset(blank());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const proceeds = watch('proceeds');
  const gl = watch('gainLossAccountId');
  const result = (isAmount(proceeds || '0') ? toUnits(proceeds || '0') : 0n) + toUnits(asset.accumulatedDepreciation) - toUnits(asset.purchaseCost);

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['accounting-assets', 'accounting-accounts', 'accounting-banks', 'accounting-journal', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.disposed'),
    mutationFn: (body) => api(`/accounting/fixed-assets/${asset.id}/dispose`, { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { date: v.date, proceeds: nz(v.proceeds), bankAccountId: toUnits(v.proceeds) > 0n ? v.bankAccountId : undefined, gainLossAccountId: nz(v.gainLossAccountId), reason: nz(v.reason) },
      { onError: (e) => setServerError(message(e)) },
    );
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('disposeTitle', { name: asset.name })}
      description={t('disposeHint')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="dispose-form" variant="danger" disabled={mutation.isPending}>
            {t('dispose')}
          </Button>
        </>
      }
    >
      <form id="dispose-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <p className="rounded-lg bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">{t('disposeBook', { book: money(asset.bookValue) })}</p>
        <Field id="ds-date" label={tc('fields.date')} required error={err('date')}>
          {(a) => <Input {...a} type="date" {...register('date')} />}
        </Field>
        <Field id="ds-proceeds" label={t('proceeds')} optionalText={t('optional')} hint={t('proceedsHint')} error={err('proceeds')}>
          {(a) => <Input {...a} inputMode="decimal" placeholder="0.00" className="tabular" {...register('proceeds')} />}
        </Field>
        <Field id="ds-bank" label={t('proceedsTo')} error={err('bankAccountId')}>
          {(a) => (
            <Select {...a} {...register('bankAccountId')}>
              <option value="">{tc('fields.none')}</option>
              {(banks.data ?? []).filter((b) => b.isActive).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ds-gl" label={t('gainLossAccount')} optionalText={t('optional')} hint={t('gainLossHint')} error={err('gainLossAccountId')}>
          {(a) => <AccountSelect id={a.id} accounts={accounts.data} filter={(x) => (x.type === 'REVENUE' || x.type === 'EXPENSE') && x.isPostable && x.isActive} value={gl} onChange={(v) => setValue('gainLossAccountId', v)} placeholder={t('gainLossDefault')} />}
        </Field>
        <Field id="ds-reason" label={t('reason')} optionalText={t('optional')} error={err('reason')}>
          {(a) => <Textarea {...a} rows={2} {...register('reason')} />}
        </Field>
        <p role="status" aria-live="polite" className={`rounded-lg px-3 py-2 text-sm font-semibold ${result < 0n ? 'bg-danger-soft text-danger' : 'bg-success-soft text-success'}`}>
          {result === 0n ? t('noGainLoss') : result > 0n ? t('gain', { amount: money(fromUnits(result)) }) : t('loss', { amount: money(fromUnits(-result)) })}
        </p>
      </form>
    </FormSheet>
  );
}
