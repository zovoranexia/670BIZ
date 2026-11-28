'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Banknote, BookCheck, Calculator, CheckCircle2, Ban } from 'lucide-react';
import { ErrorState, PageHeader, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { ConfigFormSheet, KeyVal, nz, Section, todayIso, toOptions, useBankAccounts } from './hr-shared';
import type { Run } from './payroll-view';
import { PayslipSheet, type Payslip } from './payslip-sheet';

interface RunDetail extends Run {
  payslips: Payslip[];
  accrualEntry: { id: string; entryNumber: string } | null;
  paymentEntry: { id: string; entryNumber: string } | null;
  warnings: { code: string; employeeId: string }[];
  skipped?: { employeeId: string; reason: string }[];
  notes: string | null;
  approvedAt: string | null;
  paidAt: string | null;
}

export function PayrollRunView({ id }: { id: string }) {
  const t = useTranslations('bo.payroll');
  const th = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const errorMessage = useErrorMessage();
  const canRun = useCan('payroll:run');
  const canApprove = useCan('payroll:approve');
  const canSlips = useCan('payslip:read');
  const banks = useBankAccounts();
  const [slip, setSlip] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [skipped, setSkipped] = useState<{ employeeId: string; reason: string }[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const q = useResource<RunDetail>('hr-runs', `/hr/payroll/runs/${id}`);

  const step = useApiMutation<'calculate' | 'approve' | 'post' | 'void', RunDetail>({
    resource: ['hr-runs', 'hr-payslips', 'hr-accounting'],
    silentError: true,
    successMessage: (_r, a) => t(`runs.done.${a}`),
    mutationFn: (a) => api<RunDetail>(`/hr/payroll/runs/${id}/${a}`, { method: 'POST', body: {} }),
    onSuccess: (r, a) => setSkipped(a === 'calculate' ? (r.skipped ?? []) : []),
  });
  const pay = useApiMutation<{ bankAccountId: string | null; date: string }>({
    resource: ['hr-runs', 'hr-payslips', 'hr-accounting'],
    silentError: true,
    successMessage: t('runs.done.pay'),
    mutationFn: (b) => api(`/hr/payroll/runs/${id}/pay`, { method: 'POST', body: { bankAccountId: b.bankAccountId ?? undefined, date: b.date } }),
  });

  const run = (a: 'calculate' | 'approve' | 'post' | 'void') => {
    setActionError(null);
    step.mutate(a, { onError: (e) => setActionError(errorMessage(e)) });
  };

  const back = (
    <Link href="/app/hr/payroll" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('runs.back')}
    </Link>
  );
  if (q.isError)
    return (
      <>
        {back}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  if (!q.data)
    return (
      <div aria-busy="true" aria-label={tc('table.loading')} className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  const r = q.data;
  const editable = r.status === 'DRAFT' || r.status === 'CALCULATED';
  const cur = r.currencyCode;
  const negative = new Set(r.warnings.filter((w) => w.code === 'NEGATIVE_NET').map((w) => w.employeeId));

  return (
    <div>
      {back}
      <PageHeader
        title={`${r.number}: ${r.name}`}
        subtitle={`${formatDate(r.periodStart, locale)} - ${formatDate(r.periodEnd, locale)}`}
        actions={
          <>
            {canRun && editable ? (
              <Button size="sm" disabled={step.isPending} onClick={() => run('calculate')}>
                <Calculator className="h-4 w-4" aria-hidden="true" />
                {r.status === 'DRAFT' ? t('runs.calculate') : t('runs.recalculate')}
              </Button>
            ) : null}
            {canApprove && r.status === 'CALCULATED' ? (
              <Button
                size="sm"
                disabled={step.isPending}
                onClick={async () => {
                  if (await confirm({ title: t('runs.approveTitle'), body: t('runs.approveBody'), confirmLabel: t('runs.approve') })) run('approve');
                }}
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t('runs.approve')}
              </Button>
            ) : null}
            {canApprove && r.status === 'APPROVED' && !r.posted ? (
              <Button size="sm" disabled={step.isPending} onClick={() => run('post')}>
                <BookCheck className="h-4 w-4" aria-hidden="true" />
                {t('runs.post')}
              </Button>
            ) : null}
            {canApprove && r.status === 'APPROVED' && r.posted ? (
              <Button size="sm" onClick={() => setPayOpen(true)}>
                <Banknote className="h-4 w-4" aria-hidden="true" />
                {t('runs.pay')}
              </Button>
            ) : null}
            {canRun && editable ? (
              <Button
                size="sm"
                variant="outline"
                className="text-danger hover:bg-danger-soft"
                disabled={step.isPending}
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('runs.voidTitle'), body: t('runs.voidBody'), confirmLabel: t('runs.void') })) run('void');
                }}
              >
                <Ban className="h-4 w-4" aria-hidden="true" />
                {t('runs.void')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge status={r.status} label={t(`runStatus.${r.status as 'DRAFT'}`)} />
        {r.posted ? <StatusBadge status="POSTED" label={t('runs.posted')} /> : null}
        <span className="text-sm text-muted-foreground">{t('runs.payOn', { date: formatDate(r.payDate, locale) })}</span>
      </div>
      <p className="mb-4 text-sm text-muted-foreground" aria-live="polite">
        {t(`runs.hint.${r.status as 'DRAFT'}`)}
      </p>
      {actionError ? (
        <p role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          {actionError}
        </p>
      ) : null}
      {skipped.length ? (
        <p role="status" className="mb-4 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
          {t('runs.skipped', { count: skipped.length })}: {skipped.map((s) => s.reason).join('; ')}
        </p>
      ) : null}
      {negative.size ? (
        <p role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          {t('runs.negativeNet', { count: negative.size })}
        </p>
      ) : null}

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={t('runs.gross')} value={formatMoney(r.totalGross, cur)} />
        <StatCard label={t('runs.deductions')} value={formatMoney(r.totalDeductions, cur)} />
        <StatCard label={t('runs.employerCost')} value={formatMoney(r.totalEmployerCost, cur)} />
        <StatCard label={t('runs.net')} value={formatMoney(r.totalNet, cur)} tone="success" />
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Section title={`${t('runs.payslips')} (${r.payslips.length})`}>
          {r.payslips.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('runs.noPayslips')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] text-sm">
                <caption className="sr-only">{t('runs.payslips')}</caption>
                <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 text-left font-semibold">{th('f.employee')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{t('runs.gross')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{t('runs.deductions')}</th>
                    <th scope="col" className="hidden py-2 text-right font-semibold md:table-cell">{t('runs.employerCost')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{t('runs.net')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {r.payslips.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2">
                        {canSlips ? (
                          <button type="button" className="text-left font-semibold hover:text-brand-primary hover:underline" onClick={() => setSlip(p.id)}>
                            {p.employee?.name ?? p.number}
                          </button>
                        ) : (
                          <span className="font-semibold">{p.employee?.name}</span>
                        )}
                        <span className="block text-xs text-muted-foreground">
                          {p.number}
                          {p.workedDays ? ` · ${t('runs.paidDays', { days: p.workedDays })}` : ''}
                        </span>
                      </td>
                      <td className="tabular py-2 text-right">{formatMoney(p.grossPay, cur)}</td>
                      <td className="tabular py-2 text-right">{formatMoney(p.totalDeductions, cur)}</td>
                      <td className="tabular hidden py-2 text-right md:table-cell">{formatMoney(p.employerContributions, cur)}</td>
                      <td className={`tabular py-2 text-right font-semibold ${negative.has(p.employeeId) ? 'text-danger' : ''}`}>{formatMoney(p.netPay, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
        <Section title={t('runs.ledgerTitle')}>
          <dl>
            <KeyVal label={t('runs.accrualEntry')}>{r.accrualEntry?.entryNumber}</KeyVal>
            <KeyVal label={t('runs.paymentEntry')}>{r.paymentEntry?.entryNumber}</KeyVal>
            <KeyVal label={t('runs.approvedOn')}>{r.approvedAt ? formatDate(r.approvedAt, locale) : null}</KeyVal>
            <KeyVal label={t('runs.paidOn')}>{r.paidAt ? formatDate(r.paidAt, locale) : null}</KeyVal>
            {r.notes ? <KeyVal label={t('runs.notes')}>{r.notes}</KeyVal> : null}
          </dl>
        </Section>
      </div>

      <PayslipSheet id={slip} base="/hr/payroll/payslips" onClose={() => setSlip(null)} />
      <ConfigFormSheet
        open={payOpen}
        onOpenChange={setPayOpen}
        formId="run-pay-form"
        title={t('runs.pay')}
        description={t('runs.payHint', { amount: formatMoney(r.totalNet, cur) })}
        submitLabel={t('runs.pay')}
        fields={[
          ...(banks.data ? [{ name: 'bankAccountId', label: t('runs.bankAccount'), type: 'select' as const, options: toOptions(banks.data), emptyLabel: t('runs.defaultBank') }] : []),
          { name: 'date', label: t('runs.paymentDate'), type: 'date', required: true },
        ]}
        initial={{ bankAccountId: r.bankAccountId ?? '', date: todayIso() }}
        onSubmit={(v) => pay.mutateAsync({ bankAccountId: nz(v.bankAccountId), date: String(v.date) })}
      />
    </div>
  );
}
