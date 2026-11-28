'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { ErrorState, FormSheet, Skeleton, StatusBadge, useErrorMessage, useResource, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { formatDate, formatMoney } from '@/lib/format';
import { downloadFile, KeyVal, ymd } from './hr-shared';

export interface PayslipItem {
  id: string;
  type: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
  name: string;
  amount: string;
  isTaxable: boolean;
}
export interface Payslip {
  id: string;
  number: string;
  runId: string;
  run?: { id: string; number: string; name: string; periodStart: string; periodEnd: string; payDate: string; status: string; currencyCode: string };
  employeeId: string;
  employee?: { id: string; employeeNo: string; name: string; jobTitle: string | null; department: string | null };
  baseSalary: string;
  grossPay: string;
  totalDeductions: string;
  employerContributions: string;
  netPay: string;
  workedDays: string | null;
  status: string;
  paidAt: string | null;
  items?: PayslipItem[];
}

/** Payslip detail slide-over with an authenticated PDF download. `base` decides HR vs self-service endpoints. */
export function PayslipSheet({ id, base, onClose }: { id: string | null; base: '/hr/payroll/payslips' | '/hr/me/payslips'; onClose: () => void }) {
  const t = useTranslations('bo.payroll');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const toast = useToast();
  const message = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const q = useResource<Payslip>('hr-payslips', id ? `${base}/${id}` : null);
  const p = q.data;
  const cur = p?.run?.currencyCode ?? 'USD';

  const download = async () => {
    if (!p) return;
    setBusy(true);
    try {
      await downloadFile(`${base}/${p.id}/pdf`, `${p.number}.pdf`);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  };

  const group = (type: PayslipItem['type'], title: string) => {
    const rows = p?.items?.filter((i) => i.type === type) ?? [];
    if (!rows.length) return null;
    return (
      <section aria-label={title} className="mt-4">
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        <table className="w-full text-sm">
          <caption className="sr-only">{title}</caption>
          <tbody className="divide-y divide-border">
            {rows.map((i) => (
              <tr key={i.id}>
                <th scope="row" className="py-1.5 pr-2 text-left font-normal">{i.name}</th>
                <td className="tabular py-1.5 text-right">{formatMoney(i.amount, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  };

  return (
    <FormSheet
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      width="md"
      title={p ? `${t('payslip.title')} ${p.number}` : t('payslip.title')}
      description={p?.employee?.name}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tc('actions.close')}
          </Button>
          <Button disabled={!p || busy} onClick={() => void download()}>
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('payslip.downloadPdf')}
          </Button>
        </>
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !p ? (
        <div aria-busy="true" className="space-y-3">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <div>
          <div className="mb-2 flex items-center gap-2">
            <StatusBadge status={p.status === 'FINAL' ? 'APPROVED' : p.status} label={t(`payslipStatus.${p.status as 'DRAFT'}`)} />
          </div>
          <dl>
            {p.employee ? <KeyVal label={t('payslip.employee')}>{`${p.employee.name} (${p.employee.employeeNo})`}</KeyVal> : null}
            {p.employee?.jobTitle ? <KeyVal label={t('payslip.jobTitle')}>{p.employee.jobTitle}</KeyVal> : null}
            {p.run ? <KeyVal label={t('payslip.period')}>{`${formatDate(p.run.periodStart, locale)} - ${formatDate(p.run.periodEnd, locale)}`}</KeyVal> : null}
            {p.run ? <KeyVal label={t('payslip.payDate')}>{formatDate(p.run.payDate, locale)}</KeyVal> : null}
            {p.workedDays !== null ? <KeyVal label={t('payslip.paidDays')}>{p.workedDays}</KeyVal> : null}
            {p.paidAt ? <KeyVal label={t('payslip.paidOn')}>{formatDate(ymd(p.paidAt), locale)}</KeyVal> : null}
          </dl>
          {group('EARNING', t('payslip.earnings'))}
          <div className="mt-2 flex justify-between border-t border-border pt-2 text-sm font-semibold">
            <span>{t('payslip.gross')}</span>
            <span className="tabular">{formatMoney(p.grossPay, cur)}</span>
          </div>
          {group('DEDUCTION', t('payslip.deductions'))}
          <div className="mt-4 flex justify-between rounded-lg bg-brand-tint px-3 py-2.5 text-base font-bold text-brand-primary">
            <span>{t('payslip.net')}</span>
            <span className="tabular">{formatMoney(p.netPay, cur)}</span>
          </div>
          {group('EMPLOYER_CONTRIBUTION', t('payslip.employer'))}
          <p className="mt-4 text-xs text-muted-foreground">{t('payslip.sampleNote')}</p>
        </div>
      )}
    </FormSheet>
  );
}
