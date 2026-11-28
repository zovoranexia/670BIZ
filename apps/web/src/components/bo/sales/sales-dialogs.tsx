'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { FormSheet, useApiMutation } from '@/components/bo';
import { api } from '@/lib/http';
import { parseScaled, gtStr } from './money';
import { SaveError } from './form-parts';
import { MANUAL_METHODS, newKey, SALES_RESOURCES, todayStr, useFmt, useSalesOptions } from './sales-shared';

export interface PayableInvoice {
  id: string;
  number: string;
  balanceDue: string;
  currencyCode: string;
}

/** Record a payment against one invoice. The idempotency key is regenerated every time the sheet opens. */
export function RecordPaymentSheet({ open, onOpenChange, invoice }: { open: boolean; onOpenChange: (o: boolean) => void; invoice: PayableInvoice | null }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const options = useSalesOptions();
  const banks = options.data?.bankAccounts ?? [];
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<string>('BANK_TRANSFER');
  const [bank, setBank] = useState('');
  const [date, setDate] = useState(todayStr());
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const key = useRef(newKey());

  // Keyed on primitives: callers pass a fresh `invoice` object on every render, and a refetch (window focus) must not
  // wipe what the user typed or regenerate the idempotency key of a payment that may already be in flight.
  const invoiceId = invoice?.id;
  const invoiceBalance = invoice?.balanceDue;
  useEffect(() => {
    if (!open || !invoiceId) return;
    key.current = newKey();
    setAmount((invoiceBalance ?? '0').replace(/0+$/, '').replace(/\.$/, '') || '0');
    setMethod('BANK_TRANSFER');
    setDate(todayStr());
    setReference('');
    setErrors({});
  }, [open, invoiceId, invoiceBalance]);
  useEffect(() => {
    if (open && !bank && banks.length) setBank((banks.find((b) => b.isDefault) ?? banks[0]!).id);
  }, [open, bank, banks]);

  const pay = useApiMutation<void, { paymentId: string }>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: () => api(`/invoices/${invoice!.id}/payments`, { method: 'POST', body: { amount: amount.trim(), method, bankAccountId: bank, date, reference: reference.trim() || undefined, idempotencyKey: key.current } }),
    successMessage: t('payments.toast.recorded'),
    onSuccess: () => onOpenChange(false),
  });

  const submit = () => {
    if (!invoice) return;
    const e: Record<string, string> = {};
    const a = parseScaled(amount);
    if (a === null || a <= 0n) e.amount = tc('errors.invalidAmount');
    else if (gtStr(amount, invoice.balanceDue)) e.amount = t('payments.errors.overpayment', { balance: fmt.money(invoice.balanceDue, invoice.currencyCode) });
    if (!bank) e.bank = tc('errors.required');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) e.date = tc('errors.invalidDate');
    setErrors(e);
    if (!Object.keys(e).length) pay.mutate();
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('payments.record.title')}
      description={invoice ? t('payments.record.desc', { number: invoice.number, balance: fmt.money(invoice.balanceDue, invoice.currencyCode) }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button onClick={submit} disabled={pay.isPending || !invoice}>
            {t('payments.record.submit')}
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
        <Field id="pay-amount" label={tc('fields.amount')} required error={errors.amount}>
          {(aria) => <Input {...aria} inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field id="pay-method" label={t('payments.col.method')} required>
          {(aria) => (
            <Select {...aria} value={method} onChange={(e) => setMethod(e.target.value)}>
              {MANUAL_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`method.${m}` as 'method.CASH')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="pay-bank" label={t('payments.record.account')} required error={errors.bank} hint={banks.length === 0 ? t('payments.record.noAccounts') : undefined}>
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
        <Field id="pay-date" label={tc('fields.date')} required error={errors.date}>
          {(aria) => <Input {...aria} type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />}
        </Field>
        <Field id="pay-ref" label={tc('fields.reference')} optionalText={tc('fields.none')}>
          {(aria) => <Input {...aria} value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />}
        </Field>
        <SaveError error={pay.error} />
      </form>
    </FormSheet>
  );
}

/** Asks for a reason (min 3 characters) and runs `onSubmit`. Used for voiding and declining. */
export function ReasonSheet({
  open,
  onOpenChange,
  title,
  description,
  label,
  submitLabel,
  danger = true,
  onSubmit,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  label: string;
  submitLabel: string;
  danger?: boolean;
  onSubmit: (reason: string) => void;
  pending?: boolean;
  error?: unknown;
}) {
  const tc = useTranslations('bo.common');
  const t = useTranslations('bo.sales');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) {
      setReason('');
      setErr('');
    }
  }, [open]);
  const submit = () => {
    if (reason.trim().length < 3) return setErr(t('void.reasonTooShort'));
    setErr('');
    onSubmit(reason.trim());
  };
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={submit} disabled={pending}>
            {submitLabel}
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
        <Field id="reason" label={label} required error={err}>
          {(aria) => <Textarea {...aria} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <SaveError error={error} />
      </form>
    </FormSheet>
  );
}

/** Copy text to the clipboard; falls back to a hidden textarea when the async API is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}
