'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Banknote, Link2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { boKey, ErrorState, FormSheet, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Fact, LinesCard } from './doc-parts';
import { SaveError } from './form-parts';
import { gtStr, minStr, parseScaled } from './money';
import { isPayable, MANUAL_METHODS, SALES_RESOURCES, SalesStatus, useFmt, useSalesOptions, type DocLine, type InvoiceRow } from './sales-shared';

interface CreditDetail {
  id: string;
  number: string;
  status: string;
  contactId: string;
  contact: { id: string; name: string; email: string | null };
  invoiceId: string | null;
  invoice: { id: string; number: string } | null;
  issueDate: string;
  currencyCode: string;
  reason: string | null;
  subtotal: string;
  taxTotal: string;
  total: string;
  amountApplied: string;
  balance: string;
  lines: DocLine[];
  allocations: { id: string; amount: string; appliedAt: string; invoice: { id: string; number: string } }[];
  refunds: { id: string; number: string; amount: string; method: string; paymentDate: string }[];
}

export function CreditNoteDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const confirm = useConfirm();
  const canIssue = useCan('credit_note:update');
  const canApplyP = useCan('credit_note:apply');
  const canRefundP = useCan('payment:refund');
  const cn = useResource<CreditDetail>('credit-notes', `/credit-notes/${id}`);
  const [applyOpen, setApplyOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const issue = useApiMutation<void>({ resource: SALES_RESOURCES, mutationFn: () => api(`/credit-notes/${id}/issue`, { method: 'POST' }), successMessage: t('credits.toast.issued') });

  if (cn.isError) return <ErrorState error={cn.error} onRetry={() => void cn.refetch()} />;
  if (!cn.data) return <Skeleton className="h-96 w-full" />;
  const d = cn.data;
  const cur = d.currencyCode;
  const usable = (d.status === 'ISSUED' || d.status === 'PARTIALLY_APPLIED') && gtStr(d.balance, '0');

  return (
    <div className="space-y-5">
      <PageHeader
        title={d.status === 'DRAFT' ? t('credits.draft') : d.number}
        subtitle={d.contact.name}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/app/sales/credit-notes">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {tc('actions.back')}
              </Link>
            </Button>
            {d.status === 'DRAFT' && canIssue ? (
              <Button
                size="sm"
                disabled={issue.isPending}
                onClick={async () => {
                  if (await confirm({ title: t('credits.confirm.issueTitle'), body: t('credits.confirm.issueBody'), confirmLabel: t('credits.actions.issue') })) issue.mutate();
                }}
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                {t('credits.actions.issue')}
              </Button>
            ) : null}
            {usable && canApplyP ? (
              <Button size="sm" onClick={() => setApplyOpen(true)}>
                <Link2 className="h-4 w-4" aria-hidden="true" />
                {t('credits.actions.apply')}
              </Button>
            ) : null}
            {usable && canApplyP && canRefundP ? (
              <Button size="sm" variant="outline" onClick={() => setRefundOpen(true)}>
                <Banknote className="h-4 w-4" aria-hidden="true" />
                {t('credits.actions.refund')}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('detail.summary')}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
              <Fact label={tc('fields.status')}>
                <SalesStatus status={d.status} />
              </Fact>
              <Fact label={tc('fields.customer')}>
                <Link href={`/app/crm/contacts/${d.contact.id}`} className="font-medium text-brand-primary hover:underline">
                  {d.contact.name}
                </Link>
              </Fact>
              <Fact label={tc('fields.date')}>{fmt.date(d.issueDate)}</Fact>
              <Fact label={t('credits.fromInvoiceLabel')}>
                {d.invoice ? (
                  <Link href={`/app/sales/invoices/${d.invoice.id}`} className="font-medium text-brand-primary hover:underline">
                    {d.invoice.number}
                  </Link>
                ) : (
                  '-'
                )}
              </Fact>
              <Fact label={t('credits.reason')}>{d.reason || '-'}</Fact>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('credits.balanceCard')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm" aria-live="polite">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{tc('fields.total')}</span>
              <span className="tabular">{fmt.money(d.total, cur)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('credits.used')}</span>
              <span className="tabular">{fmt.money(d.amountApplied, cur)}</span>
            </div>
            <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
              <span>{t('credits.available')}</span>
              <span className="tabular">{fmt.money(d.balance, cur)}</span>
            </div>
          </CardContent>
        </Card>
      </div>
      <LinesCard lines={d.lines} currency={cur} totals={{ subtotal: d.subtotal, tax: d.taxTotal, total: d.total }} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('credits.appliedTo')}</CardTitle>
          </CardHeader>
          <CardContent>
            {d.allocations.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('credits.noneApplied')}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.allocations.map((a) => (
                  <li key={a.id} className="flex justify-between gap-2 py-2">
                    <span>
                      <Link href={`/app/sales/invoices/${a.invoice.id}`} className="font-medium text-brand-primary hover:underline">
                        {a.invoice.number}
                      </Link>
                      <span className="ml-2 text-xs text-muted-foreground">{fmt.date(a.appliedAt)}</span>
                    </span>
                    <span className="tabular font-semibold">{fmt.money(a.amount, cur)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('credits.refunds')}</CardTitle>
          </CardHeader>
          <CardContent>
            {d.refunds.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('credits.noneRefunded')}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.refunds.map((r) => (
                  <li key={r.id} className="flex justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{r.number}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {t(`method.${r.method}` as 'method.CASH')} - {fmt.date(r.paymentDate)}
                      </span>
                    </span>
                    <span className="tabular font-semibold">{fmt.money(r.amount, cur)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
      <ApplySheet open={applyOpen} onOpenChange={setApplyOpen} cn={d} />
      <RefundSheet open={refundOpen} onOpenChange={setRefundOpen} cn={d} />
    </div>
  );
}

function ApplySheet({ open, onOpenChange, cn }: { open: boolean; onOpenChange: (o: boolean) => void; cn: CreditDetail }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [err, setErr] = useState('');
  const invoices = useQuery({
    queryKey: boKey('invoices', 'open-of', cn.contactId, 'apply'),
    queryFn: async () => (await api<{ items: InvoiceRow[] }>(`/invoices?contactId=${cn.contactId}&pageSize=100`)).items.filter((i) => isPayable(i.status) && gtStr(i.balanceDue, '0')),
    enabled: open,
  });
  const chosen = invoices.data?.find((i) => i.id === invoiceId);
  useEffect(() => {
    if (open) {
      setInvoiceId('');
      setAmount('');
      setErr('');
    }
  }, [open]);
  const chosenId = chosen?.id;
  const chosenBalance = chosen?.balanceDue;
  useEffect(() => {
    if (chosenId && chosenBalance) setAmount(minStr(cn.balance, chosenBalance).replace(/0+$/, '').replace(/\.$/, ''));
  }, [chosenId, chosenBalance, cn.balance]);

  const apply = useApiMutation<void>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: () => api(`/credit-notes/${cn.id}/apply`, { method: 'POST', body: { invoiceId, amount: amount.trim() } }),
    successMessage: t('credits.toast.applied'),
    onSuccess: () => onOpenChange(false),
  });
  const submit = () => {
    const a = parseScaled(amount);
    if (!chosen) return setErr(tc('errors.required'));
    if (a === null || a <= 0n) return setErr(tc('errors.invalidAmount'));
    if (gtStr(amount, cn.balance)) return setErr(t('credits.errors.exceedsCredit'));
    if (gtStr(amount, chosen.balanceDue)) return setErr(t('credits.errors.exceedsInvoice'));
    setErr('');
    apply.mutate();
  };
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('credits.apply.title', { number: cn.number })}
      description={t('credits.apply.desc', { balance: fmt.money(cn.balance, cn.currencyCode) })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button onClick={submit} disabled={apply.isPending}>
            {t('credits.apply.submit')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{t('credits.apply.invoice')}</legend>
          {invoices.isLoading ? <p className="text-sm text-muted-foreground">{tc('table.loading')}</p> : null}
          {invoices.data && invoices.data.length === 0 ? <p className="text-sm text-muted-foreground">{t('payments.receiveSheet.none')}</p> : null}
          <div className="space-y-2">
            {invoices.data?.map((i) => (
              <label key={i.id} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-sm has-[:checked]:border-brand-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                <span className="flex items-center gap-3">
                  <input type="radio" name="apply-invoice" value={i.id} checked={invoiceId === i.id} onChange={() => setInvoiceId(i.id)} className="h-4 w-4" />
                  <span className="font-semibold">{i.number}</span>
                </span>
                <span className="tabular">{fmt.money(i.balanceDue, i.currencyCode)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field id="apply-amount" label={tc('fields.amount')} required error={err}>
          {(aria) => <Input {...aria} inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <SaveError error={apply.error} />
      </form>
    </FormSheet>
  );
}

function RefundSheet({ open, onOpenChange, cn }: { open: boolean; onOpenChange: (o: boolean) => void; cn: CreditDetail }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const banks = useSalesOptions().data?.bankAccounts ?? [];
  const [amount, setAmount] = useState('');
  const [bank, setBank] = useState('');
  const [method, setMethod] = useState('BANK_TRANSFER');
  const [reference, setReference] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) {
      setAmount(cn.balance.replace(/0+$/, '').replace(/\.$/, ''));
      setMethod('BANK_TRANSFER');
      setReference('');
      setErr('');
    }
  }, [open, cn.balance]);
  useEffect(() => {
    if (open && !bank && banks.length) setBank((banks.find((b) => b.isDefault) ?? banks[0]!).id);
  }, [open, bank, banks]);
  const refund = useApiMutation<void>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: () => api(`/credit-notes/${cn.id}/refund`, { method: 'POST', body: { amount: amount.trim(), bankAccountId: bank, method, reference: reference.trim() || undefined } }),
    successMessage: t('credits.toast.refunded'),
    onSuccess: () => onOpenChange(false),
  });
  const submit = () => {
    const a = parseScaled(amount);
    if (a === null || a <= 0n) return setErr(tc('errors.invalidAmount'));
    if (gtStr(amount, cn.balance)) return setErr(t('credits.errors.exceedsCredit'));
    if (!bank) return setErr(t('payments.record.noAccounts'));
    setErr('');
    refund.mutate();
  };
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('credits.refund.title', { number: cn.number })}
      description={t('credits.refund.desc', { balance: fmt.money(cn.balance, cn.currencyCode) })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button variant="danger" onClick={submit} disabled={refund.isPending}>
            {t('credits.refund.submit')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field id="cr-amount" label={tc('fields.amount')} required error={err}>
          {(aria) => <Input {...aria} inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field id="cr-method" label={t('payments.col.method')} required>
          {(aria) => (
            <Select {...aria} value={method} onChange={(e) => setMethod(e.target.value)}>
              {MANUAL_METHODS.filter((m) => m !== 'CARD').map((m) => (
                <option key={m} value={m}>
                  {t(`method.${m}` as 'method.CASH')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="cr-bank" label={t('credits.refund.account')} required>
          {(aria) => (
            <Select {...aria} value={bank} onChange={(e) => setBank(e.target.value)}>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="cr-ref" label={tc('fields.reference')} optionalText={tc('fields.none')}>
          {(aria) => <Input {...aria} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />}
        </Field>
        <SaveError error={refund.error} />
      </form>
    </FormSheet>
  );
}
