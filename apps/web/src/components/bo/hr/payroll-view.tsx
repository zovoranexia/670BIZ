'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { DataTable, EmptyState, ErrorState, PageHeader, RowLink, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { CheckField, ConfigFormSheet, nz, Section, str, todayIso, toOptions, useBankAccounts, type FieldDef, type FormValues } from './hr-shared';

export interface Run {
  id: string;
  number: string;
  name: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: string;
  posted: boolean;
  currencyCode: string;
  totalGross: string;
  totalDeductions: string;
  totalEmployerCost: string;
  totalNet: string;
  bankAccountId: string | null;
}
interface Component {
  id: string;
  name: string;
  code: string;
  type: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
  calcMethod: 'FIXED' | 'PERCENT_OF_BASE' | 'PERCENT_OF_GROSS';
  value: string;
  isTaxable: boolean;
  isActive: boolean;
  sortOrder: number;
  accountId: string | null;
  account: { id: string; code: string; name: string } | null;
}
interface Bracket {
  upTo: string | null;
  rate: string;
}
interface PayrollSettings {
  incomeTax: { enabled: boolean; label: string; brackets: Bracket[]; liabilityAccount?: string | null };
  currencyCode: string;
}

export const RUN_STATUSES = ['DRAFT', 'CALCULATED', 'APPROVED', 'PAID', 'VOID'] as const;

export function PayrollView() {
  const t = useTranslations('bo.payroll');
  const canRun = useCan('payroll:run');
  const canApprove = useCan('payroll:approve');
  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <p role="note" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {t('sampleBanner')}
      </p>
      <Tabs defaultValue="runs">
        <TabsList aria-label={t('title')}>
          <TabsTrigger value="runs">{t('tabs.runs')}</TabsTrigger>
          <TabsTrigger value="components">{t('tabs.components')}</TabsTrigger>
          <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="runs">
          <RunsPanel canRun={canRun} />
        </TabsContent>
        <TabsContent value="components">
          <ComponentsPanel canRun={canRun} />
        </TabsContent>
        <TabsContent value="settings">
          <TaxSettingsPanel canEdit={canApprove} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ runs
function RunsPanel({ canRun }: { canRun: boolean }) {
  const t = useTranslations('bo.payroll');
  const th = useTranslations('bo.hr');
  const locale = (typeof document !== 'undefined' ? document.documentElement.lang : 'en') || 'en';
  const ls = useListState({ status: '' });
  const list = useList<Run>('hr-runs', '/hr/payroll/runs', ls.params);
  const banks = useBankAccounts();
  const [open, setOpen] = useState(false);
  const create = useApiMutation<Record<string, unknown>, Run>({ resource: 'hr-runs', silentError: true, successMessage: t('runs.created'), mutationFn: (body) => api<Run>('/hr/payroll/runs', { method: 'POST', body }) });

  const cols: Column<Run>[] = [
    { key: 'number', header: t('runs.number'), cell: (r) => <RowLink href={`/app/hr/payroll/${r.id}`}>{r.number}</RowLink> },
    { key: 'name', header: t('runs.name'), cell: (r) => r.name },
    { key: 'period', header: t('runs.period'), cell: (r) => `${formatDate(r.periodStart, locale)} - ${formatDate(r.periodEnd, locale)}`, hideBelow: 'md' },
    { key: 'net', header: t('runs.net'), align: 'right', cell: (r) => <span className="tabular">{formatMoney(r.totalNet, r.currencyCode)}</span> },
    { key: 'status', header: th('f.status'), cell: (r) => <StatusBadge status={r.status} label={t(`runStatus.${r.status as 'DRAFT'}`)} /> },
    { key: 'posted', header: t('runs.ledger'), cell: (r) => (r.posted ? t('runs.posted') : '-'), hideBelow: 'lg' },
  ];
  const fields: FieldDef[] = [
    { name: 'name', label: t('runs.name'), required: true, maxLength: 120, wide: true },
    { name: 'periodStart', label: t('runs.periodStart'), type: 'date', required: true },
    { name: 'periodEnd', label: t('runs.periodEnd'), type: 'date', required: true },
    { name: 'payDate', label: t('runs.payDate'), type: 'date', required: true },
    ...(banks.data ? [{ name: 'bankAccountId', label: t('runs.bankAccount'), type: 'select' as const, options: toOptions(banks.data), emptyLabel: t('runs.defaultBank') }] : []),
    { name: 'notes', label: t('runs.notes'), type: 'textarea' },
  ];
  const first = `${todayIso().slice(0, 8)}01`;
  return (
    <>
      <DataTable
        caption={t('tabs.runs')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/hr/payroll/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('runs.empty')}
        emptyBody={t('runs.emptyBody')}
        toolbar={
          <>
            <Select aria-label={th('f.status')} className="h-9 w-44" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{th('filters.allStatuses')}</option>
              {RUN_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`runStatus.${s}`)}
                </option>
              ))}
            </Select>
            {canRun ? (
              <Button size="sm" className="ml-auto" onClick={() => setOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('runs.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <ConfigFormSheet
        open={open}
        onOpenChange={setOpen}
        formId="run-form"
        title={t('runs.new')}
        description={t('runs.newHint')}
        fields={fields}
        initial={{ name: '', periodStart: first, periodEnd: todayIso(), payDate: todayIso(), bankAccountId: '', notes: '' }}
        onSubmit={(v) => create.mutateAsync({ name: str(v.name).trim(), periodStart: v.periodStart, periodEnd: v.periodEnd, payDate: v.payDate, bankAccountId: nz(v.bankAccountId), notes: nz(v.notes) })}
      />
    </>
  );
}

// ------------------------------------------------------------------ components
function ComponentsPanel({ canRun }: { canRun: boolean }) {
  const t = useTranslations('bo.payroll');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const q = useResource<Component[]>('hr-components', '/hr/payroll/components');
  const [editing, setEditing] = useState<Component | 'new' | null>(null);
  const [assign, setAssign] = useState<Component | null>(null);
  const save = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-components'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id, body }) => (id ? api(`/hr/payroll/components/${id}`, { method: 'PATCH', body }) : api('/hr/payroll/components', { method: 'POST', body })),
  });
  const remove = useApiMutation<string>({ resource: ['hr-components'], successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/payroll/components/${id}`, { method: 'DELETE' }) });
  const assignAll = useApiMutation<{ id: string; effectiveFrom: string }>({
    resource: ['hr-assignments'],
    silentError: true,
    successMessage: (r) => t('components.assignedTo', { count: (r as { created: number }).created }),
    mutationFn: ({ id, effectiveFrom }) => api(`/hr/payroll/components/${id}/assign-all`, { method: 'POST', body: { effectiveFrom } }),
  });
  const accounts = useResource<{ id: string; code: string; name: string }[]>('hr-expense-accounts', editing ? '/hr/expense-claims/accounts' : null);

  const current = editing && editing !== 'new' ? editing : null;
  const fields = useMemo<FieldDef[]>(
    () => [
      { name: 'name', label: tc('fields.name'), required: true, maxLength: 120, wide: true },
      { name: 'code', label: t('components.code'), required: true, maxLength: 30 },
      { name: 'type', label: tc('fields.type'), type: 'select', required: true, options: (['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION'] as const).map((v) => ({ value: v, label: t(`componentType.${v}`) })) },
      { name: 'calcMethod', label: t('components.calc'), type: 'select', required: true, options: (['FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS'] as const).map((v) => ({ value: v, label: t(`calcMethod.${v}`) })), hint: t('components.calcHint') },
      { name: 'value', label: t('components.value'), type: 'money', required: true, hint: t('components.valueHint') },
      { name: 'sortOrder', label: t('components.order'), type: 'number' },
      { name: 'accountId', label: t('components.account'), type: 'select', options: (accounts.data ?? []).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` })), emptyLabel: t('components.defaultAccount'), hint: t('components.accountHint') },
      { name: 'isTaxable', label: t('components.taxable'), type: 'checkbox', hint: t('components.taxableHint') },
      { name: 'isActive', label: tc('fields.active'), type: 'checkbox' },
    ],
    [t, tc, accounts.data],
  );
  const initial: FormValues = {
    name: current?.name ?? '',
    code: current?.code ?? '',
    type: current?.type ?? 'EARNING',
    calcMethod: current?.calcMethod ?? 'FIXED',
    value: current ? current.value.replace(/\.?0+$/, '') || '0' : '0',
    sortOrder: String(current?.sortOrder ?? 0),
    accountId: current?.accountId ?? '',
    isTaxable: current?.isTaxable ?? true,
    isActive: current?.isActive ?? true,
  };

  return (
    <div className="space-y-3">
      {canRun ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('components.new')}
          </Button>
        </div>
      ) : null}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-40 w-full" />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('components.empty')}>{t('components.emptyBody')}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t('tabs.components')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{tc('fields.name')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{tc('fields.type')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('components.value')}</th>
                <th scope="col" className="hidden px-3 py-2.5 text-left font-semibold md:table-cell">{t('components.account')}</th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{tc('fields.status')}</th>
                <th scope="col" className="px-3 py-2.5"><span className="sr-only">{tc('actions.actions')}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2.5 font-semibold">
                    {c.name} <span className="text-xs font-normal text-muted-foreground">{c.code}</span>
                  </td>
                  <td className="px-3 py-2.5">{t(`componentType.${c.type}`)}</td>
                  <td className="tabular px-3 py-2.5 text-right">
                    {c.calcMethod === 'FIXED' ? c.value : `${c.value}% ${t(`calcShort.${c.calcMethod as 'PERCENT_OF_BASE'}`)}`}
                  </td>
                  <td className="hidden px-3 py-2.5 md:table-cell">{c.account ? `${c.account.code} ${c.account.name}` : '-'}</td>
                  <td className="px-3 py-2.5">
                    <StatusBadge status={c.isActive ? 'ACTIVE' : 'INACTIVE'} label={c.isActive ? tc('fields.active') : tc('fields.inactive')} />
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    {canRun ? (
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" aria-label={`${t('components.assignAll')}: ${c.name}`} title={t('components.assignAll')} onClick={() => setAssign(c)}>
                          <Users className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${c.name}`} onClick={() => setEditing(c)}>
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${tc('actions.delete')}: ${c.name}`}
                          onClick={async () => {
                            if (await confirm({ danger: true, body: t('components.deleteBody', { name: c.name }) })) remove.mutate(c.id);
                          }}
                        >
                          <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfigFormSheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        formId="component-form"
        title={current ? t('components.edit') : t('components.new')}
        fields={fields}
        initial={initial}
        onSubmit={(v) => save.mutateAsync({ id: current?.id, body: { name: str(v.name).trim(), code: str(v.code).trim(), type: v.type, calcMethod: v.calcMethod, value: str(v.value) || '0', sortOrder: Number(v.sortOrder) || 0, accountId: nz(v.accountId), isTaxable: v.isTaxable === true, isActive: v.isActive === true } })}
      />
      <ConfigFormSheet
        open={assign !== null}
        onOpenChange={(o) => !o && setAssign(null)}
        formId="assign-all-form"
        title={t('components.assignAll')}
        description={assign ? t('components.assignAllHint', { name: assign.name }) : undefined}
        fields={[{ name: 'effectiveFrom', label: t('components.effectiveFrom'), type: 'date', required: true }]}
        initial={{ effectiveFrom: todayIso() }}
        onSubmit={(v) => assignAll.mutateAsync({ id: assign!.id, effectiveFrom: str(v.effectiveFrom) })}
      />
    </div>
  );
}

// ------------------------------------------------------------------ tax table (organization setting)
const SAMPLE_BRACKETS: Bracket[] = [
  { upTo: '500', rate: '0' },
  { upTo: null, rate: '10' },
];

function TaxSettingsPanel({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('bo.payroll');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const q = useResource<PayrollSettings>('hr-payroll-settings', '/hr/settings/payroll');
  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState('');
  const [rows, setRows] = useState<Bracket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (q.data && !dirty) {
      setEnabled(q.data.incomeTax.enabled);
      setLabel(q.data.incomeTax.label);
      setRows(q.data.incomeTax.brackets.length ? q.data.incomeTax.brackets : SAMPLE_BRACKETS);
    }
  }, [q.data, dirty]);

  const save = useApiMutation<void>({
    resource: ['hr-payroll-settings'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: () => api('/hr/settings/payroll', { method: 'PUT', body: { incomeTax: { enabled, label: label.trim() || 'SAMPLE', brackets: rows.map((r) => ({ upTo: r.upTo === null || r.upTo === '' ? null : r.upTo, rate: r.rate })), liabilityAccount: q.data?.incomeTax.liabilityAccount ?? null } } }),
    onSuccess: () => setDirty(false),
  });
  const edit = (fn: () => void) => {
    fn();
    setDirty(true);
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  return (
    <Section title={t('settings.taxTitle')}>
      <p className="mb-3 text-sm text-muted-foreground">{t('settings.taxIntro')}</p>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await save.mutateAsync();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <CheckField id="tax-enabled" label={t('settings.taxEnabled')} checked={enabled} disabled={!canEdit} onChange={(v) => edit(() => setEnabled(v))} />
        <Field id="tax-label" label={t('settings.taxLabel')} hint={t('settings.taxLabelHint')}>
          {(aria) => <Input {...aria} value={label} maxLength={200} disabled={!canEdit} onChange={(e) => edit(() => setLabel(e.target.value))} />}
        </Field>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <caption className="sr-only">{t('settings.brackets')}</caption>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 text-left font-semibold">{t('settings.upTo')}</th>
                <th scope="col" className="py-2 text-left font-semibold">{t('settings.rate')}</th>
                <th scope="col" className="py-2"><span className="sr-only">{tc('actions.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const last = i === rows.length - 1;
                return (
                  <tr key={i}>
                    <td className="py-1.5 pr-3">
                      {last ? (
                        <span className="text-muted-foreground">{t('settings.noLimit')}</span>
                      ) : (
                        <Input aria-label={`${t('settings.upTo')} ${i + 1}`} inputMode="decimal" className="h-9 w-40" disabled={!canEdit} value={r.upTo ?? ''} onChange={(e) => edit(() => setRows((cur) => cur.map((x, idx) => (idx === i ? { ...x, upTo: e.target.value } : x))))} />
                      )}
                    </td>
                    <td className="py-1.5 pr-3">
                      <Input aria-label={`${t('settings.rate')} ${i + 1}`} inputMode="decimal" className="h-9 w-28" disabled={!canEdit} value={r.rate} onChange={(e) => edit(() => setRows((cur) => cur.map((x, idx) => (idx === i ? { ...x, rate: e.target.value } : x))))} />
                    </td>
                    <td className="py-1.5 text-right">
                      {canEdit && rows.length > 1 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`${tc('actions.remove')} ${i + 1}`}
                          onClick={() =>
                            edit(() =>
                              setRows((cur) => {
                                const next = cur.filter((_, idx) => idx !== i);
                                return next.map((x, idx) => (idx === next.length - 1 ? { ...x, upTo: null } : x));
                              }),
                            )
                          }
                        >
                          <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={rows.length >= 12} onClick={() => edit(() => setRows((cur) => [...cur.slice(0, -1), { upTo: '', rate: '0' }, { ...cur[cur.length - 1]!, upTo: null }]))}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('settings.addBracket')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => edit(() => (setRows(SAMPLE_BRACKETS), setLabel(t('settings.sampleLabel'))))}>
              {t('settings.loadSample')}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('settings.readOnly')}</p>
        )}
        <p className="text-xs text-muted-foreground">{t('settings.periodNote', { currency: q.data.currencyCode })}</p>
        {error ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        ) : null}
        {canEdit ? (
          <Button type="submit" disabled={save.isPending || !dirty}>
            {tc('actions.save')}
          </Button>
        ) : null}
      </form>
    </Section>
  );
}
