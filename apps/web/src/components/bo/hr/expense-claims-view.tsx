'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Pencil, Plus, Send, Trash2, Wallet, X } from 'lucide-react';
import { DataTable, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { ConfigFormSheet, fieldErrors, KeyVal, MONEY_RE, nz, str, sumMoney, todayIso, toOptions, useBankAccounts, useEmployeeOptions, ymd, type FormValues } from './hr-shared';

interface ClaimLine {
  id?: string;
  expenseDate: string;
  category: string;
  description: string | null;
  amount: string;
  accountId: string | null;
}
interface Claim {
  id: string;
  number: string;
  employeeId: string;
  employee?: { id: string; employeeNo: string; name: string };
  title: string;
  status: string;
  currencyCode: string;
  totalAmount: string;
  submittedAt: string | null;
  rejectionReason: string | null;
  paidAt: string | null;
  notes: string | null;
  createdAt: string;
  items?: ClaimLine[];
  accrualEntry?: { id: string; entryNumber: string } | null;
  paymentEntry?: { id: string; entryNumber: string } | null;
}
interface ExpenseAccount {
  id: string;
  code: string;
  name: string;
}

const STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'] as const;

export function ExpenseClaimsView() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canApprove = useCan('expense_claim:approve');
  const canCreate = useCan('expense_claim:create');
  const ls = useListState({ status: '' });
  const list = useList<Claim>('hr-claims', '/hr/expense-claims', ls.params);
  const [form, setForm] = useState<Claim | 'new' | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  const cols: Column<Claim>[] = [
    {
      key: 'number',
      header: t('claims.number'),
      cell: (c) => (
        <button type="button" className="font-semibold hover:text-brand-primary hover:underline" onClick={() => setDetail(c.id)}>
          {c.number}
        </button>
      ),
    },
    { key: 'title', header: t('claims.claimTitle'), cell: (c) => c.title },
    ...(canApprove ? [{ key: 'employee', header: t('f.employee'), cell: (c: Claim) => c.employee?.name ?? '-', hideBelow: 'md' } as Column<Claim>] : []),
    { key: 'date', header: tc('fields.date'), cell: (c) => formatDate(c.createdAt, locale), hideBelow: 'md' },
    { key: 'total', header: tc('fields.total'), align: 'right', cell: (c) => <span className="tabular">{formatMoney(c.totalAmount, c.currencyCode)}</span> },
    { key: 'status', header: t('f.status'), cell: (c) => <StatusBadge status={c.status} label={t(`status.${c.status as 'DRAFT'}`)} /> },
  ];

  return (
    <div>
      <PageHeader title={t('claims.title')} subtitle={t('claims.subtitle')} />
      <DataTable
        caption={t('claims.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(c) => c.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('claims.empty')}
        emptyBody={t('claims.emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('f.status')} className="h-9 w-44" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            {canCreate ? (
              <Button size="sm" className="ml-auto" onClick={() => setForm('new')}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('claims.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <ClaimFormSheet open={form !== null} onOpenChange={(o) => !o && setForm(null)} claim={form && form !== 'new' ? form : null} onSaved={(c) => setDetail(c.id)} />
      <ClaimDetailSheet id={detail} onClose={() => setDetail(null)} onEdit={(c) => setForm(c)} />
    </div>
  );
}

// ------------------------------------------------------------------ create / edit
function emptyLine(): ClaimLine {
  return { expenseDate: todayIso(), category: '', description: '', amount: '', accountId: null };
}

function ClaimFormSheet({ open, onOpenChange, claim, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; claim: Claim | null; onSaved: (c: Claim) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const canApprove = useCan('expense_claim:approve');
  const people = useEmployeeOptions();
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [lines, setLines] = useState<ClaimLine[]>([emptyLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const editing = !!claim;
  const full = useResource<Claim>('hr-claims', open && claim ? `/hr/expense-claims/${claim.id}` : null);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setFormError(null);
    setEmployeeId('');
    if (!claim) {
      setTitle('');
      setNotes('');
      setLines([emptyLine()]);
    }
  }, [open, claim]);
  useEffect(() => {
    const c = full.data;
    if (open && c && claim && c.id === claim.id) {
      setTitle(c.title);
      setNotes(c.notes ?? '');
      setLines((c.items ?? []).map((i) => ({ ...i, expenseDate: ymd(i.expenseDate), amount: i.amount.replace(/\.?0+$/, '') || '0', description: i.description ?? '' })));
    }
  }, [full.data, open, claim]);

  const save = useApiMutation<{ submit: boolean }, Claim>({
    resource: ['hr-claims'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: async ({ submit }) => {
      const body = { title: title.trim(), notes: nz(notes), lines: lines.map((l) => ({ expenseDate: l.expenseDate, category: l.category.trim(), description: nz(l.description ?? ''), amount: l.amount.trim(), accountId: l.accountId || null })) };
      if (editing) {
        const saved = await api<Claim>(`/hr/expense-claims/${claim!.id}`, { method: 'PATCH', body });
        return submit ? api<Claim>(`/hr/expense-claims/${claim!.id}/submit`, { method: 'POST', body: {} }) : saved;
      }
      return api<Claim>('/hr/expense-claims', { method: 'POST', body: { ...body, submit, employeeId: employeeId || undefined } });
    },
    onSuccess: (c) => onSaved(c),
  });

  const total = useMemo(() => sumMoney(lines.map((l) => l.amount.trim())), [lines]);
  const setLine = (i: number, patch: Partial<ClaimLine>) => setLines((cur) => cur.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!title.trim()) errs.title = tc('errors.required');
    lines.forEach((l, i) => {
      if (!l.category.trim()) errs[`lines.${i}.category`] = tc('errors.required');
      if (!MONEY_RE.test(l.amount.trim()) || Number(l.amount) <= 0) errs[`lines.${i}.amount`] = tc('errors.invalidAmount');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(l.expenseDate)) errs[`lines.${i}.expenseDate`] = tc('errors.invalidDate');
    });
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };
  const submit = async (submitNow: boolean) => {
    setFormError(null);
    if (!validate()) return;
    try {
      await save.mutateAsync({ submit: submitNow });
      onOpenChange(false);
    } catch (e) {
      const fe = fieldErrors(e);
      setErrors(fe);
      if (!Object.keys(fe).length) setFormError(errorMessage(e));
    }
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={editing ? t('claims.edit') : t('claims.new')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => void submit(false)}>
            {t('claims.saveDraft')}
          </Button>
          <Button type="button" disabled={save.isPending} onClick={() => void submit(true)}>
            <Send className="h-4 w-4" aria-hidden="true" />
            {t('claims.submit')}
          </Button>
        </>
      }
    >
      <form className="grid gap-4" noValidate onSubmit={(e) => e.preventDefault()}>
        <Field id="cl-title" label={t('claims.claimTitle')} required error={errors.title}>
          {(aria) => <Input {...aria} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        {canApprove && !editing ? (
          <Field id="cl-emp" label={t('claims.onBehalf')}>
            {(aria) => (
              <Select {...aria} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">{t('leave.myself')}</option>
                {toOptions((people.data ?? []).map((p) => ({ id: p.id, name: p.name }))).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">{t('claims.lines')}</legend>
          {lines.map((l, i) => (
            <div key={i} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-12">
              <Field id={`cl-date-${i}`} label={tc('fields.date')} required error={errors[`lines.${i}.expenseDate`]} className="sm:col-span-3">
                {(aria) => <Input {...aria} type="date" value={l.expenseDate} onChange={(e) => setLine(i, { expenseDate: e.target.value })} />}
              </Field>
              <Field id={`cl-cat-${i}`} label={tc('fields.category')} required error={errors[`lines.${i}.category`]} className="sm:col-span-4">
                {(aria) => <Input {...aria} value={l.category} maxLength={80} placeholder={t('claims.categoryPlaceholder')} onChange={(e) => setLine(i, { category: e.target.value })} />}
              </Field>
              <Field id={`cl-amt-${i}`} label={tc('fields.amount')} required error={errors[`lines.${i}.amount`]} className="sm:col-span-3">
                {(aria) => <Input {...aria} inputMode="decimal" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} />}
              </Field>
              <div className="flex items-end sm:col-span-2">
                <Button type="button" variant="ghost" size="sm" disabled={lines.length === 1} aria-label={`${tc('actions.remove')} ${i + 1}`} onClick={() => setLines((cur) => cur.filter((_, idx) => idx !== i))}>
                  <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                  {tc('actions.remove')}
                </Button>
              </div>
              <Field id={`cl-desc-${i}`} label={t('claims.note')} className="sm:col-span-12">
                {(aria) => <Input {...aria} value={l.description ?? ''} maxLength={300} onChange={(e) => setLine(i, { description: e.target.value })} />}
              </Field>
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button type="button" variant="outline" size="sm" disabled={lines.length >= 50} onClick={() => setLines((cur) => [...cur, emptyLine()])}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('claims.addLine')}
            </Button>
            <p aria-live="polite" className="text-sm font-semibold">
              {t('claims.total')}: <span className="tabular">{total}</span>
            </p>
          </div>
        </fieldset>
        <Field id="cl-notes" label={tc('fields.notes')}>
          {(aria) => <Textarea {...aria} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
        {formError ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {formError}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------ detail + workflow
function ClaimDetailSheet({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (c: Claim) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canApprove = useCan('expense_claim:approve');
  const canCreate = useCan('expense_claim:create');
  const q = useResource<Claim>('hr-claims', id ? `/hr/expense-claims/${id}` : null);
  const banks = useBankAccounts();
  const accounts = useResource<ExpenseAccount[]>('hr-expense-accounts', id && canApprove ? '/hr/expense-claims/accounts' : null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [lineAccounts, setLineAccounts] = useState<Record<string, string>>({});
  const c = q.data;

  const act = useApiMutation<'submit' | 'delete'>({
    resource: ['hr-claims'],
    mutationFn: (a) => (a === 'delete' ? api(`/hr/expense-claims/${id}`, { method: 'DELETE' }) : api(`/hr/expense-claims/${id}/submit`, { method: 'POST', body: {} })),
    successMessage: (_r, a) => (a === 'delete' ? tc('toast.deleted') : t('claims.submitted')),
    onSuccess: (_r, a) => a === 'delete' && onClose(),
  });
  const approve = useApiMutation<void>({ resource: ['hr-claims'], silentError: true, successMessage: t('claims.approved'), mutationFn: () => api(`/hr/expense-claims/${id}/approve`, { method: 'POST', body: { accounts: Object.entries(lineAccounts).filter(([, a]) => a).map(([itemId, accountId]) => ({ itemId, accountId })) } }) });
  const reject = useApiMutation<string>({ resource: ['hr-claims'], silentError: true, successMessage: t('claims.rejected'), mutationFn: (reason) => api(`/hr/expense-claims/${id}/reject`, { method: 'POST', body: { reason } }) });
  const pay = useApiMutation<FormValues>({ resource: ['hr-claims'], silentError: true, successMessage: t('claims.paid'), mutationFn: (v) => api(`/hr/expense-claims/${id}/pay`, { method: 'POST', body: { bankAccountId: nz(v.bankAccountId) ?? undefined, date: nz(v.date) ?? undefined } }) });

  const [approveError, setApproveError] = useState<string | null>(null);
  const errorMessage = useErrorMessage();

  return (
    <>
      <FormSheet
        open={id !== null}
        onOpenChange={(o) => !o && onClose()}
        width="lg"
        title={c ? `${t('claims.title')} ${c.number}` : t('claims.title')}
        description={c?.title}
        footer={
          c ? (
            <>
              {c.status === 'DRAFT' && canCreate ? (
                <>
                  <Button variant="outline" className="text-danger" onClick={async () => (await confirm({ danger: true, body: t('claims.deleteBody') })) && act.mutate('delete')}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    {tc('actions.delete')}
                  </Button>
                  <Button variant="outline" onClick={() => onEdit(c)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                    {tc('actions.edit')}
                  </Button>
                  <Button disabled={act.isPending} onClick={() => act.mutate('submit')}>
                    <Send className="h-4 w-4" aria-hidden="true" />
                    {t('claims.submit')}
                  </Button>
                </>
              ) : null}
              {c.status === 'SUBMITTED' && canApprove ? (
                <>
                  <Button variant="outline" onClick={() => setRejectOpen(true)}>
                    <X className="h-4 w-4" aria-hidden="true" />
                    {tc('actions.reject')}
                  </Button>
                  <Button
                    onClick={() => {
                      setLineAccounts(Object.fromEntries((c.items ?? []).map((i) => [i.id!, i.accountId ?? ''])));
                      setApproveError(null);
                      setApproveOpen(true);
                    }}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {tc('actions.approve')}
                  </Button>
                </>
              ) : null}
              {c.status === 'APPROVED' && canApprove ? (
                <Button onClick={() => setPayOpen(true)}>
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                  {t('claims.reimburse')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !c ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <div>
            <StatusBadge status={c.status} label={t(`status.${c.status as 'DRAFT'}`)} />
            <dl className="mt-3">
              {c.employee ? <KeyVal label={t('f.employee')}>{c.employee.name}</KeyVal> : null}
              <KeyVal label={tc('fields.total')}>{formatMoney(c.totalAmount, c.currencyCode)}</KeyVal>
              {c.submittedAt ? <KeyVal label={t('claims.submittedOn')}>{formatDate(c.submittedAt, locale)}</KeyVal> : null}
              {c.rejectionReason ? <KeyVal label={t('claims.rejectionReason')}>{c.rejectionReason}</KeyVal> : null}
              {c.paidAt ? <KeyVal label={t('claims.paidOn')}>{formatDate(c.paidAt, locale)}</KeyVal> : null}
              {c.accrualEntry ? <KeyVal label={t('claims.accrualEntry')}>{c.accrualEntry.entryNumber}</KeyVal> : null}
              {c.paymentEntry ? <KeyVal label={t('claims.paymentEntry')}>{c.paymentEntry.entryNumber}</KeyVal> : null}
              {c.notes ? <KeyVal label={tc('fields.notes')}>{c.notes}</KeyVal> : null}
            </dl>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[24rem] text-sm">
                <caption className="sr-only">{t('claims.lines')}</caption>
                <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 text-left font-semibold">{tc('fields.date')}</th>
                    <th scope="col" className="py-2 text-left font-semibold">{tc('fields.category')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{tc('fields.amount')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(c.items ?? []).map((i) => (
                    <tr key={i.id}>
                      <td className="py-2">{formatDate(i.expenseDate, locale)}</td>
                      <td className="py-2">
                        {i.category}
                        {i.description ? <span className="block text-xs text-muted-foreground">{i.description}</span> : null}
                      </td>
                      <td className="tabular py-2 text-right">{formatMoney(i.amount, c.currencyCode)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </FormSheet>

      <FormSheet
        open={approveOpen}
        onOpenChange={setApproveOpen}
        width="md"
        title={t('claims.approveTitle')}
        description={t('claims.approveHint')}
        footer={
          <>
            <Button variant="outline" onClick={() => setApproveOpen(false)}>
              {tc('actions.cancel')}
            </Button>
            <Button
              disabled={approve.isPending}
              onClick={async () => {
                setApproveError(null);
                try {
                  await approve.mutateAsync();
                  setApproveOpen(false);
                } catch (e) {
                  setApproveError(errorMessage(e));
                }
              }}
            >
              {t('claims.approveAndPost')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {(c?.items ?? []).map((i) => (
            <Field key={i.id} id={`ap-${i.id}`} label={`${i.category} · ${formatMoney(i.amount, c!.currencyCode)}`}>
              {(aria) => (
                <Select {...aria} value={lineAccounts[i.id!] ?? ''} onChange={(e) => setLineAccounts((cur) => ({ ...cur, [i.id!]: e.target.value }))}>
                  <option value="">{t('claims.defaultAccount')}</option>
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ))}
          {approveError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {approveError}
            </p>
          ) : null}
        </div>
      </FormSheet>

      <ConfigFormSheet
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        formId="claim-reject-form"
        title={t('claims.rejectTitle')}
        submitLabel={tc('actions.reject')}
        fields={[{ name: 'reason', label: t('claims.rejectionReason'), type: 'textarea', required: true, maxLength: 500 }]}
        initial={{ reason: '' }}
        onSubmit={(v) => reject.mutateAsync(str(v.reason).trim())}
      />
      <ConfigFormSheet
        open={payOpen}
        onOpenChange={setPayOpen}
        formId="claim-pay-form"
        title={t('claims.reimburse')}
        description={t('claims.payHint')}
        submitLabel={t('claims.reimburse')}
        fields={[
          ...(banks.data ? [{ name: 'bankAccountId', label: t('claims.payFrom'), type: 'select' as const, options: toOptions(banks.data), emptyLabel: t('claims.defaultBank') }] : []),
          { name: 'date', label: t('claims.payDate'), type: 'date', required: true },
        ]}
        initial={{ bankAccountId: '', date: todayIso() }}
        onSubmit={(v) => pay.mutateAsync(v)}
      />
    </>
  );
}
