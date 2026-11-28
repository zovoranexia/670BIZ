'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Undo2 } from 'lucide-react';
import { ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { EntryStatus, entryTotal, SourceBadge, type JournalEntryRow } from './journal-view';
import { fromUnits, Money, ReasonDialog, SectionCard, toUnits, useAccountingError, useDate } from './lib';

interface Detail extends JournalEntryRow {
  postedAt: string;
  reversalOf: { id: string; entryNumber: string } | null;
}

const REVERSIBLE = new Set(['MANUAL', 'SYSTEM']);

export function JournalEntryView({ id }: { id: string }) {
  const t = useTranslations('bo.accounting.journal');
  const tc = useTranslations('bo.common');
  const fmtDate = useDate();
  const message = useAccountingError();
  const router = useRouter();
  const canReverse = useCan('journal_entry:reverse');
  const q = useResource<Detail>('accounting-journal', `/accounting/journal/${id}`);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reverse = useApiMutation<string, { id: string }>({
    resource: ['accounting-journal', 'accounting-accounts', 'accounting-banks', 'accounting-reports'],
    silentError: true,
    successMessage: t('toast.reversed'),
    mutationFn: (reason) => api<{ id: string }>(`/accounting/journal/${id}/reverse`, { method: 'POST', body: reason ? { reason } : {} }),
    onSuccess: (res) => {
      setOpen(false);
      router.push(`/app/accounting/journal/${res.id}`);
    },
  });

  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const e = q.data;
  if (!e) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label={tc('table.loading')}>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const debit = e.lines.reduce((s, l) => s + toUnits(l.debit), 0n);
  const credit = e.lines.reduce((s, l) => s + toUnits(l.credit), 0n);
  const reversible = REVERSIBLE.has(e.sourceType) && !e.reversedBy && !e.reversalOfId;

  return (
    <div className="space-y-5">
      <Link href="/app/accounting/journal" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t('backToJournal')}
      </Link>
      <PageHeader
        title={e.entryNumber}
        subtitle={e.memo ?? undefined}
        actions={
          <>
            <EntryStatus entry={e} />
            {canReverse && reversible ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setError(null);
                  setOpen(true);
                }}
              >
                <Undo2 className="h-4 w-4" aria-hidden="true" />
                {t('reverse')}
              </Button>
            ) : null}
          </>
        }
      />

      <SectionCard title={t('details')}>
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{tc('fields.date')}</dt>
            <dd className="mt-0.5 font-medium tabular">{fmtDate(e.entryDate)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{t('source')}</dt>
            <dd className="mt-0.5"><SourceBadge source={e.sourceType} /></dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{tc('fields.total')}</dt>
            <dd className="mt-0.5 font-medium"><Money value={entryTotal(e)} currency={e.currencyCode} /></dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{t('posted')}</dt>
            <dd className="mt-0.5 font-medium tabular">{fmtDate(e.postedAt)}</dd>
          </div>
        </dl>
        {e.reversedBy ? (
          <p className="mt-4 rounded-lg bg-surface-sunken px-3 py-2 text-sm">
            {t('reversedBy')}{' '}
            <Link className="font-semibold text-brand-primary hover:underline" href={`/app/accounting/journal/${e.reversedBy.id}`}>
              {e.reversedBy.entryNumber}
            </Link>
          </p>
        ) : null}
        {e.reversalOf ? (
          <p className="mt-4 rounded-lg bg-surface-sunken px-3 py-2 text-sm">
            {t('reversalOf')}{' '}
            <Link className="font-semibold text-brand-primary hover:underline" href={`/app/accounting/journal/${e.reversalOf.id}`}>
              {e.reversalOf.entryNumber}
            </Link>
          </p>
        ) : null}
        {!REVERSIBLE.has(e.sourceType) && !e.reversalOfId ? <p className="mt-4 text-sm text-muted-foreground">{t('ownedByDocument')}</p> : null}
      </SectionCard>

      <SectionCard title={t('lines')}>
        <div className="-mx-4 overflow-x-auto">
          <table className="w-full min-w-[32rem] border-collapse text-sm">
            <caption className="sr-only">{t('linesCaption')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 text-left">{t('account')}</th>
                <th scope="col" className="px-4 py-2 text-left">{tc('fields.description')}</th>
                <th scope="col" className="px-4 py-2 text-right">{t('debit')}</th>
                <th scope="col" className="px-4 py-2 text-right">{t('credit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {e.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2">
                    <span className="font-mono text-xs">{l.account?.code}</span> {l.account?.name}
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">{l.description ?? ''}</td>
                  <td className="px-4 py-2 text-right">{toUnits(l.debit) !== 0n ? <Money value={l.debit} currency={e.currencyCode} /> : ''}</td>
                  <td className="px-4 py-2 text-right">{toUnits(l.credit) !== 0n ? <Money value={l.credit} currency={e.currencyCode} /> : ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border-strong font-semibold">
              <tr>
                <td className="px-4 py-2.5" colSpan={2}>{tc('fields.total')}</td>
                <td className="px-4 py-2.5 text-right"><Money value={fromUnits(debit)} currency={e.currencyCode} /></td>
                <td className="px-4 py-2.5 text-right"><Money value={fromUnits(credit)} currency={e.currencyCode} /></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </SectionCard>

      <ReasonDialog
        open={open}
        onOpenChange={setOpen}
        title={t('reverseTitle', { number: e.entryNumber })}
        body={t('reverseBody')}
        confirmLabel={t('reverse')}
        pending={reverse.isPending}
        error={error}
        onConfirm={(reason) => {
          setError(null);
          reverse.mutate(reason, { onError: (err) => setError(message(err)) });
        }}
      />
    </div>
  );
}
