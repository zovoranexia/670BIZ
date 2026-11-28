'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ErrorState, PageHeader, Skeleton, StatCard, StatusBadge, useApiMutation, useCan, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import { api, ApiError } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { ClockCard } from './attendance-view';
import type { Employee } from './employee-form';
import { KeyVal, Section } from './hr-shared';
import { PayslipSheet, type Payslip } from './payslip-sheet';

interface MeRes {
  employee: Employee & { isManager: boolean };
  leaveBalances: { id: string; leaveType: { name: string }; entitled: string; carriedOver: string; used: string; remaining: string }[];
}
interface PolicyRow {
  id: string;
  title: string;
  version: number;
  requiresAcknowledgement: boolean;
  acknowledged: boolean | null;
}

/** Self-service page: the signed-in employee's own record, leave balances, payslips and policies to acknowledge. */
export function MyHrView() {
  const t = useTranslations('bo.hr');
  const tp = useTranslations('bo.payroll');
  const locale = useLocale();
  const canSlips = useCan('payslip:read_own');
  const canPolicies = useCan('hr_policy:read');
  const me = useResource<MeRes>('hr-me', '/hr/me');
  const slips = useResource<{ items: Payslip[] }>('hr-payslips', canSlips ? '/hr/me/payslips?pageSize=24' : null, ['mine']);
  const policies = useResource<{ items: PolicyRow[] }>('hr-policies', canPolicies ? '/hr/policies?pageSize=100' : null, ['mine']);
  const [open, setOpen] = useState<string | null>(null);
  const ack = useApiMutation<string>({ resource: ['hr-policies'], successMessage: t('policies.acknowledgedToast'), mutationFn: (id) => api(`/hr/policies/${id}/acknowledge`, { method: 'POST', body: {} }) });

  if (me.isError) {
    if (me.error instanceof ApiError && me.error.code === 'NO_EMPLOYEE_PROFILE') {
      return (
        <div>
          <PageHeader title={t('me.title')} />
          <p className="rounded-lg border border-border bg-surface-sunken px-4 py-3 text-sm text-muted-foreground">{t('me.noProfile')}</p>
        </div>
      );
    }
    return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  }
  if (!me.data)
    return (
      <div aria-busy="true" className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  const e = me.data.employee;
  const pending = (policies.data?.items ?? []).filter((p) => p.requiresAcknowledgement && p.acknowledged === false);

  return (
    <div className="space-y-5">
      <PageHeader title={t('me.title')} subtitle={[e.jobTitle, e.department?.name, e.employeeNo].filter(Boolean).join(' · ')} />
      <ClockCard />

      {pending.length ? (
        <Section title={t('me.policiesToAck')}>
          <ul className="divide-y divide-border text-sm">
            {pending.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="font-semibold">
                  {p.title} <span className="font-normal text-muted-foreground">v{p.version}</span>
                </span>
                <span className="flex gap-2">
                  <Link href="/app/hr/policies" className="inline-flex h-9 items-center text-sm font-semibold text-brand-primary hover:underline">
                    {t('me.read')}
                  </Link>
                  <Button size="sm" disabled={ack.isPending} onClick={() => ack.mutate(p.id)}>
                    {t('policies.acknowledge')}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <section aria-label={t('leave.myBalances')} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {me.data.leaveBalances.map((b) => (
          <StatCard key={b.id} label={b.leaveType.name} value={t('leave.daysLeft', { days: b.remaining })} hint={t('leave.usedOf', { used: b.used, total: String(Number(b.entitled) + Number(b.carriedOver)) })} />
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t('me.profile')}>
          <dl>
            <KeyVal label={t('f.manager')}>{e.manager?.name}</KeyVal>
            <KeyVal label={t('f.hireDate')}>{formatDate(e.hireDate, locale)}</KeyVal>
            <KeyVal label={t('f.employmentType')}>{t(`employmentType.${e.employmentType as 'FULL_TIME'}`)}</KeyVal>
            <KeyVal label={t('f.status')}>
              <StatusBadge status={e.status} label={t(`status.${e.status as 'ACTIVE'}`)} />
            </KeyVal>
            <KeyVal label={t('f.email')}>{e.email}</KeyVal>
            <KeyVal label={t('f.phone')}>{e.phone}</KeyVal>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">{t('me.profileNote')}</p>
        </Section>
        <Section title={t('me.shortcuts')}>
          <ul className="space-y-2 text-sm font-semibold text-brand-primary">
            <li>
              <Link className="hover:underline" href="/app/hr/leave">
                {t('me.requestLeave')}
              </Link>
            </li>
            <li>
              <Link className="hover:underline" href="/app/hr/expense-claims">
                {t('me.fileClaim')}
              </Link>
            </li>
            <li>
              <Link className="hover:underline" href="/app/hr/attendance">
                {t('me.myAttendance')}
              </Link>
            </li>
          </ul>
        </Section>
      </div>

      {canSlips ? (
        <Section title={t('me.payslips')}>
          {slips.isError ? (
            <ErrorState error={slips.error} onRetry={() => void slips.refetch()} />
          ) : !slips.data ? (
            <Skeleton className="h-24 w-full" />
          ) : slips.data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('me.noPayslips')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[26rem] text-sm">
                <caption className="sr-only">{t('me.payslips')}</caption>
                <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 text-left font-semibold">{tp('payslip.period')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{tp('payslip.payDate')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{tp('payslip.net')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{t('f.status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {slips.data.items.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2">
                        <button type="button" className="font-semibold hover:text-brand-primary hover:underline" onClick={() => setOpen(p.id)}>
                          {p.run ? `${formatDate(p.run.periodStart, locale)} - ${formatDate(p.run.periodEnd, locale)}` : p.number}
                        </button>
                      </td>
                      <td className="py-2">{p.run ? formatDate(p.run.payDate, locale) : '-'}</td>
                      <td className="tabular py-2 text-right">{formatMoney(p.netPay, p.run?.currencyCode ?? 'USD')}</td>
                      <td className="py-2">
                        <StatusBadge status={p.status === 'FINAL' ? 'APPROVED' : p.status} label={tp(`payslipStatus.${p.status as 'DRAFT'}`)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      ) : null}
      <PayslipSheet id={open} base="/hr/me/payslips" onClose={() => setOpen(null)} />
    </div>
  );
}
