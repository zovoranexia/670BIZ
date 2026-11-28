'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Field, Input, Label, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { boKey, DataTable, FormSheet, PageHeader, RowLink, StatCard, useApiMutation, useCan, useList, useListState, type Column } from '@/components/bo';
import { SaveError } from './form-parts';
import { gtStr, parseScaled } from './money';
import { RecordPaymentSheet, type PayableInvoice } from './sales-dialogs';
import { ALL_METHODS, ContactPicker, isPayable, PAYMENT_STATUSES, SALES_RESOURCES, SalesStatus, useFmt, useSalesOptions, type ContactLite, type InvoiceRow } from './sales-shared';

interface PaymentRow {
  id: string;
  number: string;
  direction: 'INBOUND' | 'OUTBOUND';
  method: string;
  status: string;
  paymentDate: string;
  amount: string;
  unallocatedAmount: string;
  currencyCode: string;
  reference: string | null;
  contact: { id: string; name: string } | null;
  bankAccount: { id: string; name: string } | null;
  allocations: { id: string; amount: string; invoice: { id: string; number: string } | null }[];
}
type PaymentsPage = { totals: { received: string; refunded: string; unallocated: string } };

export interface RefundablePayment {
  id: string;
  number: string;
  amount: string;
  currencyCode: string;
}

export function PaymentsView() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const options = useSalesOptions();
  const currency = options.data?.currencyCode ?? 'USD';
  const canCreate = useCan('payment:create');
  const canRefund = useCan('payment:refund');
  const ls = useListState({ direction: '', method: '', status: '', contactId: '', from: '', to: '' });
  const [contact, setContact] = useState<ContactLite | null>(null);
  const list = useList<PaymentRow>('payments', '/payments', ls.params);
  const totals = (list.data as unknown as PaymentsPage | undefined)?.totals;
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [refund, setRefund] = useState<RefundablePayment | null>(null);

  const cols: Column<PaymentRow>[] = [
    { key: 'number', header: t('payments.col.number'), cell: (r) => <span className="font-semibold">{r.number}</span> },
    { key: 'date', header: tc('fields.date'), cell: (r) => fmt.date(r.paymentDate) },
    { key: 'customer', header: tc('fields.customer'), cell: (r) => (r.contact ? <span className="block max-w-[14rem] truncate">{r.contact.name}</span> : '-'), hideBelow: 'sm' },
    {
      key: 'invoices',
      header: t('payments.col.invoices'),
      hideBelow: 'md',
      cell: (r) =>
        r.allocations.length === 0 ? (
          <span className="text-muted-foreground">{r.reference ?? '-'}</span>
        ) : (
          <span className="flex flex-wrap gap-x-2">
            {r.allocations.map((a) => (a.invoice ? <RowLink key={a.id} href={`/app/sales/invoices/${a.invoice.id}`}>{a.invoice.number}</RowLink> : null))}
          </span>
        ),
    },
    { key: 'method', header: t('payments.col.method'), cell: (r) => t(`method.${r.method}` as 'method.CASH'), hideBelow: 'sm' },
    { key: 'status', header: tc('fields.status'), cell: (r) => (r.direction === 'OUTBOUND' ? <SalesStatus status="REFUND" /> : <SalesStatus status={r.status} />) },
    {
      key: 'amount',
      header: tc('fields.amount'),
      align: 'right',
      cell: (r) => (
        <span className={r.direction === 'OUTBOUND' ? 'tabular text-danger' : 'tabular'}>
          {r.direction === 'OUTBOUND' ? '-' : ''}
          {fmt.money(r.amount, r.currencyCode)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (r) =>
        canRefund && r.direction === 'INBOUND' && r.allocations.length > 0 && (r.status === 'COMPLETED' || r.status === 'PARTIALLY_REFUNDED') ? (
          <Button
            size="sm"
            variant="outline"
            onClick={(e) => {
              e.stopPropagation();
              setRefund({ id: r.id, number: r.number, amount: r.amount, currencyCode: r.currencyCode });
            }}
          >
            {t('payments.refund.action')}
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('payments.title')}
        subtitle={t('payments.subtitle')}
        actions={
          canCreate ? (
            <Button onClick={() => setReceiveOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('payments.receive')}
            </Button>
          ) : undefined
        }
      />
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label={t('payments.stats.received')} value={totals ? fmt.money(totals.received, currency) : undefined} loading={list.isLoading} tone="success" />
        <StatCard label={t('payments.stats.refunded')} value={totals ? fmt.money(totals.refunded, currency) : undefined} loading={list.isLoading} />
        <StatCard label={t('payments.stats.unallocated')} value={totals ? fmt.money(totals.unallocated, currency) : undefined} loading={list.isLoading} hint={t('payments.stats.unallocatedHint')} />
      </div>
      <DataTable
        caption={t('payments.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('payments.searchPlaceholder')}
        emptyTitle={t('payments.empty')}
        toolbar={
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-52">
              <Label htmlFor="pay-f-customer" className="mb-1 text-xs">
                {tc('fields.customer')}
              </Label>
              <ContactPicker
                id="pay-f-customer"
                value={contact}
                onChange={(c) => {
                  setContact(c);
                  ls.setFilters({ contactId: c?.id ?? '' });
                }}
                placeholder={tc('fields.all')}
                className="[&_input]:h-9"
              />
            </div>
            <div>
              <Label htmlFor="pay-f-dir" className="mb-1 text-xs">
                {tc('fields.type')}
              </Label>
              <Select id="pay-f-dir" className="h-9 w-36" value={ls.filters.direction} onChange={(e) => ls.setFilters({ direction: e.target.value })}>
                <option value="">{tc('fields.all')}</option>
                <option value="INBOUND">{t('payments.direction.INBOUND')}</option>
                <option value="OUTBOUND">{t('payments.direction.OUTBOUND')}</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="pay-f-method" className="mb-1 text-xs">
                {t('payments.col.method')}
              </Label>
              <Select id="pay-f-method" className="h-9 w-40" value={ls.filters.method} onChange={(e) => ls.setFilters({ method: e.target.value })}>
                <option value="">{tc('fields.all')}</option>
                {ALL_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`method.${m}` as 'method.CASH')}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="pay-f-status" className="mb-1 text-xs">
                {tc('fields.status')}
              </Label>
              <Select id="pay-f-status" className="h-9 w-44" value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })}>
                <option value="">{tc('fields.all')}</option>
                {PAYMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}` as 'status.PAID')}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="pay-f-from" className="mb-1 text-xs">
                {tc('fields.from')}
              </Label>
              <Input id="pay-f-from" type="date" className="h-9 w-40" value={ls.filters.from} onChange={(e) => ls.setFilters({ from: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="pay-f-to" className="mb-1 text-xs">
                {tc('fields.to')}
              </Label>
              <Input id="pay-f-to" type="date" className="h-9 w-40" value={ls.filters.to} onChange={(e) => ls.setFilters({ to: e.target.value })} />
            </div>
          </div>
        }
      />
      <ReceivePaymentSheet open={receiveOpen} onOpenChange={setReceiveOpen} />
      <RefundPaymentSheet payment={refund} onClose={() => setRefund(null)} />
    </div>
  );
}

/** Step 1 of "receive payment": choose the customer and one of their open invoices; step 2 is the shared record-payment sheet. */
export function ReceivePaymentSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const [contact, setContact] = useState<ContactLite | null>(null);
  const [invoiceId, setInvoiceId] = useState('');
  const [pay, setPay] = useState<PayableInvoice | null>(null);

  useEffect(() => {
    if (open) {
      setContact(null);
      setInvoiceId('');
    }
  }, [open]);
  const invoices = useQuery({
    queryKey: boKey('invoices', 'open-of', contact?.id),
    queryFn: async () => (await api<{ items: InvoiceRow[] }>(`/invoices?contactId=${contact!.id}&pageSize=100`)).items.filter((i) => isPayable(i.status) && gtStr(i.balanceDue, '0')),
    enabled: open && !!contact,
  });
  const chosen = invoices.data?.find((i) => i.id === invoiceId) ?? null;

  return (
    <>
      <FormSheet
        open={open}
        onOpenChange={onOpenChange}
        title={t('payments.receiveSheet.title')}
        description={t('payments.receiveSheet.desc')}
        footer={
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {tc('actions.cancel')}
            </Button>
            <Button
              disabled={!chosen}
              onClick={() => {
                if (!chosen) return;
                setPay({ id: chosen.id, number: chosen.number, balanceDue: chosen.balanceDue, currencyCode: chosen.currencyCode });
                onOpenChange(false);
              }}
            >
              {t('payments.receiveSheet.next')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field id="rcv-customer" label={tc('fields.customer')} required>
            {(aria) => <ContactPicker {...aria} value={contact} onChange={(c) => { setContact(c); setInvoiceId(''); }} placeholder={t('picker.customerPlaceholder')} />}
          </Field>
          {contact ? (
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium">{t('payments.receiveSheet.openInvoices')}</legend>
              {invoices.isLoading ? <p className="text-sm text-muted-foreground">{tc('table.loading')}</p> : null}
              {invoices.data && invoices.data.length === 0 ? <p className="text-sm text-muted-foreground">{t('payments.receiveSheet.none')}</p> : null}
              <div className="space-y-2" aria-live="polite">
                {invoices.data?.map((i) => (
                  <label key={i.id} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-sm has-[:checked]:border-brand-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                    <span className="flex items-center gap-3">
                      <input type="radio" name="rcv-invoice" value={i.id} checked={invoiceId === i.id} onChange={() => setInvoiceId(i.id)} className="h-4 w-4" />
                      <span>
                        <span className="block font-semibold">{i.number}</span>
                        <span className="text-xs text-muted-foreground">{t('payments.receiveSheet.due', { date: fmt.date(i.dueDate) })}</span>
                      </span>
                    </span>
                    <span className="tabular font-semibold">{fmt.money(i.balanceDue, i.currencyCode)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <p className="text-xs text-muted-foreground">{t('payments.receiveSheet.noteUnallocated')}</p>
        </div>
      </FormSheet>
      <RecordPaymentSheet open={pay !== null} onOpenChange={(o) => !o && setPay(null)} invoice={pay} />
    </>
  );
}

/** Refund (part of) a customer payment: Dr AR / Cr bank, re-opens the invoice balance. */
export function RefundPaymentSheet({ payment, onClose }: { payment: RefundablePayment | null; onClose: () => void }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const options = useSalesOptions();
  const banks = options.data?.bankAccounts ?? [];
  const [amount, setAmount] = useState('');
  const [bank, setBank] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (payment) {
      setAmount(payment.amount.replace(/0+$/, '').replace(/\.$/, ''));
      setReason('');
      setErr({});
    }
  }, [payment]);

  const refund = useApiMutation<void>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: () => api(`/payments/${payment!.id}/refund`, { method: 'POST', body: { amount: amount.trim(), bankAccountId: bank || undefined, reason: reason.trim() || undefined } }),
    successMessage: t('payments.toast.refunded'),
    onSuccess: onClose,
  });
  const submit = () => {
    if (!payment) return;
    const e: Record<string, string> = {};
    const a = parseScaled(amount);
    if (a === null || a <= 0n) e.amount = tc('errors.invalidAmount');
    else if (gtStr(amount, payment.amount)) e.amount = t('payments.refund.tooMuch', { max: fmt.money(payment.amount, payment.currencyCode) });
    setErr(e);
    if (!Object.keys(e).length) refund.mutate();
  };
  return (
    <FormSheet
      open={payment !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('payments.refund.title', { number: payment?.number ?? '' })}
      description={t('payments.refund.desc')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tc('actions.cancel')}
          </Button>
          <Button variant="danger" onClick={submit} disabled={refund.isPending}>
            {t('payments.refund.submit')}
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
        <Field id="rf-amount" label={tc('fields.amount')} required error={err.amount}>
          {(aria) => <Input {...aria} inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field id="rf-bank" label={t('payments.refund.account')} hint={t('payments.refund.accountHint')}>
          {(aria) => (
            <Select {...aria} value={bank} onChange={(e) => setBank(e.target.value)}>
              <option value="">{t('payments.refund.sameAccount')}</option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="rf-reason" label={t('payments.refund.reason')} optionalText={tc('fields.none')}>
          {(aria) => <Textarea {...aria} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <SaveError error={refund.error} />
      </form>
    </FormSheet>
  );
}

