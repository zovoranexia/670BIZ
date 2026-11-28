'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { ErrorState, PageHeader, Skeleton, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Link, useRouter } from '@/i18n/navigation';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { useQueryClient } from '@tanstack/react-query';
import { EmployeeFormSheet, type Employee } from './employee-form';
import { ConfigFormSheet, KeyVal, Section, todayIso, type FieldDef } from './hr-shared';
import { PayslipSheet, type Payslip } from './payslip-sheet';

interface Assignment {
  id: string;
  componentId: string;
  component: { id: string; name: string; code: string; type: string; calcMethod: string; value: string };
  valueOverride: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}
interface Component {
  id: string;
  name: string;
  code: string;
  type: string;
  isActive: boolean;
}
interface Balance {
  id: string;
  leaveType: { id: string; name: string };
  entitled: string;
  carriedOver: string;
  used: string;
  remaining: string;
}

export function EmployeeDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const message = useErrorMessage();
  const canUpdate = useCan('employee:update');
  const canDelete = useCan('employee:delete');
  const canPay = useCan('payroll:read');
  const canLeave = useCan('leave:approve');
  const canSlips = useCan('payslip:read');
  const [edit, setEdit] = useState(false);
  const path = `/hr/employees/${id}`;
  const q = useResource<Employee>('hr-employees', path);

  const back = (
    <Link href="/app/hr/employees" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('employees.back')}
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
        <Skeleton className="h-48 w-full" />
      </div>
    );
  const e = q.data;

  const remove = async () => {
    if (!(await confirm({ danger: true, body: t('employees.deleteBody', { name: e.name }) }))) return;
    try {
      await api(path, { method: 'DELETE' });
      qc.removeQueries({ queryKey: boKey('hr-employees', 'one', path) });
      void qc.invalidateQueries({ queryKey: ['bo', 'hr-employees'] });
      void qc.invalidateQueries({ queryKey: ['bo', 'hr-options'] });
      toast.success(tc('toast.deleted'));
      router.push('/app/hr/employees');
    } catch (err) {
      toast.error(message(err));
    }
  };

  const address = [e.addressLine1, e.city, e.country].filter(Boolean).join(', ');
  const masked = !e.compensationVisible;

  return (
    <div>
      {back}
      <PageHeader
        title={e.name}
        subtitle={[e.jobTitle, e.department?.name, e.employeeNo].filter(Boolean).join(' · ')}
        actions={
          <>
            {canUpdate ? (
              <Button variant="outline" size="sm" onClick={() => setEdit(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
            {canDelete ? (
              <Button variant="outline" size="sm" className="text-danger hover:bg-danger-soft" onClick={() => void remove()}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge status={e.status} label={t(`status.${e.status as 'ACTIVE'}`)} />
        <span className="text-sm text-muted-foreground">{t(`employmentType.${e.employmentType as 'FULL_TIME'}`)}</span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t('detail.employment')}>
          <dl>
            <KeyVal label={t('f.department')}>{e.department?.name}</KeyVal>
            <KeyVal label={t('f.jobTitle')}>{e.jobTitle}</KeyVal>
            <KeyVal label={t('f.manager')}>{e.manager ? <Link className="text-brand-primary hover:underline" href={`/app/hr/employees/${e.manager.id}`}>{e.manager.name}</Link> : null}</KeyVal>
            <KeyVal label={t('f.hireDate')}>{formatDate(e.hireDate, locale)}</KeyVal>
            <KeyVal label={t('f.probationEnd')}>{e.probationEndDate ? formatDate(e.probationEndDate, locale) : null}</KeyVal>
            <KeyVal label={t('f.terminationDate')}>{e.terminationDate ? formatDate(e.terminationDate, locale) : null}</KeyVal>
            <KeyVal label={t('f.loginAccount')}>{e.user ? `${e.user.name} (${e.user.email})` : t('detail.noLogin')}</KeyVal>
          </dl>
        </Section>
        <Section title={t('detail.contact')}>
          <dl>
            <KeyVal label={t('f.email')}>{e.email}</KeyVal>
            <KeyVal label={t('f.phone')}>{e.phone}</KeyVal>
            <KeyVal label={t('f.address')}>{address}</KeyVal>
            <KeyVal label={t('f.dateOfBirth')}>{e.dateOfBirth ? formatDate(e.dateOfBirth, locale) : null}</KeyVal>
            <KeyVal label={t('f.gender')}>{e.gender}</KeyVal>
            <KeyVal label={t('detail.emergency')}>{e.emergencyContact ? `${e.emergencyContact.name} · ${e.emergencyContact.phone}${e.emergencyContact.relationship ? ` (${e.emergencyContact.relationship})` : ''}` : null}</KeyVal>
          </dl>
        </Section>
        <Section title={t('detail.compensation')}>
          {masked ? (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t('detail.compensationHidden')}
            </p>
          ) : (
            <dl>
              <KeyVal label={t('f.baseSalary')}>{e.baseSalary ? `${formatMoney(e.baseSalary, e.currencyCode)} / ${t(`payFrequency.${e.payFrequency as 'MONTHLY'}`)}` : null}</KeyVal>
              <KeyVal label={t('f.bankName')}>{e.bankName}</KeyVal>
              <KeyVal label={t('f.bankAccount')}>{e.bankAccountNumber}</KeyVal>
              <KeyVal label={t('f.nationalId')}>{e.nationalId}</KeyVal>
              <KeyVal label={t('f.taxId')}>{e.taxId}</KeyVal>
              <KeyVal label={t('f.socialSecurity')}>{e.socialSecurityNo}</KeyVal>
            </dl>
          )}
        </Section>
        <Section title={t('detail.reports')}>
          {e.reports && e.reports.length ? (
            <ul className="divide-y divide-border text-sm">
              {e.reports.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                  <Link href={`/app/hr/employees/${r.id}`} className="font-semibold hover:text-brand-primary hover:underline">
                    {r.name}
                  </Link>
                  <span className="text-muted-foreground">{r.jobTitle}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t('detail.noReports')}</p>
          )}
        </Section>
      </div>

      {canPay || canLeave || canSlips ? (
        <Tabs defaultValue={canPay ? 'pay' : canLeave ? 'leave' : 'payslips'} className="mt-6">
          <TabsList aria-label={t('detail.moreTabs')}>
            {canPay ? <TabsTrigger value="pay">{t('detail.payComponents')}</TabsTrigger> : null}
            {canLeave ? <TabsTrigger value="leave">{t('detail.leaveBalances')}</TabsTrigger> : null}
            {canSlips ? <TabsTrigger value="payslips">{t('detail.payslips')}</TabsTrigger> : null}
          </TabsList>
          {canPay ? (
            <TabsContent value="pay">
              <AssignmentsPanel employeeId={id} />
            </TabsContent>
          ) : null}
          {canLeave ? (
            <TabsContent value="leave">
              <BalancesPanel employeeId={id} />
            </TabsContent>
          ) : null}
          {canSlips ? (
            <TabsContent value="payslips">
              <EmployeePayslips employeeId={id} />
            </TabsContent>
          ) : null}
        </Tabs>
      ) : null}
      <EmployeeFormSheet open={edit} onOpenChange={setEdit} employee={e} />
    </div>
  );
}

function AssignmentsPanel({ employeeId }: { employeeId: string }) {
  const t = useTranslations('bo.hr');
  const tp = useTranslations('bo.payroll');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canRun = useCan('payroll:run');
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const list = useResource<Assignment[]>('hr-assignments', `/hr/payroll/assignments?employeeId=${employeeId}`);
  const comps = useResource<Component[]>('hr-components', open ? '/hr/payroll/components' : null);

  const add = useApiMutation<Record<string, unknown>>({ resource: 'hr-assignments', silentError: true, successMessage: tc('toast.created'), mutationFn: (body) => api('/hr/payroll/assignments', { method: 'POST', body }) });
  const remove = useApiMutation<string>({ resource: 'hr-assignments', successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/payroll/assignments/${id}`, { method: 'DELETE' }) });

  const fields: FieldDef[] = [
    { name: 'componentId', label: tp('components.component'), type: 'select', required: true, options: (comps.data ?? []).filter((c) => c.isActive).map((c) => ({ value: c.id, label: `${c.name} (${c.code})` })) },
    { name: 'valueOverride', label: tp('components.override'), type: 'money', hint: tp('components.overrideHint') },
    { name: 'effectiveFrom', label: tp('components.effectiveFrom'), type: 'date', required: true },
    { name: 'effectiveTo', label: tp('components.effectiveTo'), type: 'date' },
  ];

  return (
    <Section
      title={t('detail.payComponents')}
      actions={
        canRun ? (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {tp('components.assign')}
          </Button>
        ) : null
      }
    >
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-24 w-full" />
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('detail.noAssignments')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <caption className="sr-only">{t('detail.payComponents')}</caption>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 text-left font-semibold">{tp('components.name')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{tp('components.value')}</th>
                <th scope="col" className="py-2 text-left font-semibold">{tp('components.effective')}</th>
                <th scope="col" className="py-2"><span className="sr-only">{tc('actions.actions')}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.data.map((a) => (
                <tr key={a.id}>
                  <td className="py-2">
                    {a.component.name}
                    <span className="ml-2 text-xs text-muted-foreground">{tp(`componentType.${a.component.type as 'EARNING'}`)}</span>
                  </td>
                  <td className="tabular py-2 text-right">{a.valueOverride ?? a.component.value}{a.component.calcMethod === 'FIXED' ? '' : '%'}</td>
                  <td className="py-2">
                    {formatDate(a.effectiveFrom, locale)}
                    {a.effectiveTo ? ` - ${formatDate(a.effectiveTo, locale)}` : ''}
                  </td>
                  <td className="py-2 text-right">
                    {canRun ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${tc('actions.remove')}: ${a.component.name}`}
                        onClick={async () => {
                          if (await confirm({ danger: true, title: tc('actions.remove'), body: tp('components.unassignBody'), confirmLabel: tc('actions.remove') })) remove.mutate(a.id);
                        }}
                      >
                        <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfigFormSheet
        open={open}
        onOpenChange={setOpen}
        formId="assignment-form"
        title={tp('components.assign')}
        fields={fields}
        initial={{ componentId: '', valueOverride: '', effectiveFrom: todayIso(), effectiveTo: '' }}
        onSubmit={(v) => add.mutateAsync({ employeeId, componentId: v.componentId, valueOverride: v.valueOverride ? v.valueOverride : null, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo ? v.effectiveTo : null })}
      />
    </Section>
  );
}

function BalancesPanel({ employeeId }: { employeeId: string }) {
  const t = useTranslations('bo.hr');
  const year = Number(todayIso().slice(0, 4));
  const q = useResource<Balance[]>('hr-balances', `/hr/leave/balances?employeeId=${employeeId}&year=${year}`);
  return (
    <Section title={`${t('detail.leaveBalances')} ${year}`}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-24 w-full" />
      ) : q.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('leave.noBalances')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <caption className="sr-only">{t('detail.leaveBalances')}</caption>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 text-left font-semibold">{t('leave.type')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{t('leave.entitled')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{t('leave.carriedOver')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{t('leave.used')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{t('leave.remaining')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.map((b) => (
                <tr key={b.id}>
                  <td className="py-2">{b.leaveType.name}</td>
                  <td className="tabular py-2 text-right">{b.entitled}</td>
                  <td className="tabular py-2 text-right">{b.carriedOver}</td>
                  <td className="tabular py-2 text-right">{b.used}</td>
                  <td className="tabular py-2 text-right font-semibold">{b.remaining}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function EmployeePayslips({ employeeId }: { employeeId: string }) {
  const t = useTranslations('bo.hr');
  const tp = useTranslations('bo.payroll');
  const locale = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const q = useResource<{ items: Payslip[] }>('hr-payslips', `/hr/payroll/payslips?employeeId=${employeeId}&pageSize=24`);
  return (
    <Section title={t('detail.payslips')}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-24 w-full" />
      ) : q.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('detail.noPayslips')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <caption className="sr-only">{t('detail.payslips')}</caption>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 text-left font-semibold">{tp('payslip.period')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{tp('payslip.gross')}</th>
                <th scope="col" className="py-2 text-right font-semibold">{tp('payslip.net')}</th>
                <th scope="col" className="py-2 text-left font-semibold">{t('f.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.items.map((p) => (
                <tr key={p.id}>
                  <td className="py-2">
                    <button type="button" className="font-semibold hover:text-brand-primary hover:underline" onClick={() => setOpen(p.id)}>
                      {p.run ? `${formatDate(p.run.periodStart, locale)} - ${formatDate(p.run.periodEnd, locale)}` : p.number}
                    </button>
                  </td>
                  <td className="tabular py-2 text-right">{formatMoney(p.grossPay, p.run?.currencyCode ?? 'USD')}</td>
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
      <PayslipSheet id={open} base="/hr/payroll/payslips" onClose={() => setOpen(null)} />
    </Section>
  );
}
