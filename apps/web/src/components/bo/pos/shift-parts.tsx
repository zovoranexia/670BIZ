'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { cn } from '@/lib/utils';
import { formatDate, formatMoney } from '@/lib/format';
import { parseScaled, scaledOrZero, scaledToString } from '../sales/money';
import { PosDialog, escapeHtml, printHtml } from './pos-ui';
import type { Register, Session } from './pos-shared';

const POS_RESOURCES = ['pos-sessions', 'pos-registers', 'pos-session'];

const dt = (v: string | null | undefined, locale: string) => (v ? formatDate(v, locale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');

/** Opening a shift: counts the float that is in the drawer. */
export function OpenShiftPanel({ register, currency, onOpened }: { register: Register; currency: string; onOpened: (s: Session) => void }) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [float, setFloat] = useState('0');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState('');
  const open = useApiMutation<void, Session>({
    resource: POS_RESOURCES,
    silentError: true,
    mutationFn: () => api<Session>('/pos/sessions', { method: 'POST', body: { registerId: register.id, openingCash: float.trim() || '0', notes: notes.trim() || undefined } }),
    successMessage: t('shift.toast.opened'),
    onSuccess: onOpened,
  });
  const submit = () => {
    if (parseScaled(float.trim() || '0') === null) return setErr(tc('errors.invalidAmount'));
    setErr('');
    open.mutate();
  };
  return (
    <Card className="mx-auto max-w-lg">
      <CardHeader>
        <CardTitle>{t('shift.openTitle', { name: register.name })}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <p className="text-sm text-muted-foreground">
            {t('shift.openDesc', { warehouse: register.warehouse?.name ?? t('shift.defaultWarehouse'), account: register.defaultBankAccount?.name ?? t('shift.defaultCash') })}
          </p>
          <Field id="open-float" label={t('shift.openingFloat')} required error={err} hint={t('shift.openingFloatHint', { currency })}>
            {(aria) => <Input {...aria} inputMode="decimal" autoFocus className="tabular h-14 text-right text-2xl" value={float} onChange={(e) => setFloat(e.target.value)} />}
          </Field>
          <Field id="open-notes" label={tc('fields.notes')} optionalText={tc('fields.none')}>
            {(aria) => <Textarea {...aria} rows={2} value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />}
          </Field>
          {open.error ? (
            <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
              {message(open.error)}
            </p>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={open.isPending}>
            {t('shift.open')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Paid in / paid out of the drawer. */
export function CashMovementSheet({ open, onOpenChange, session, currency }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; currency: string }) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [type, setType] = useState<'IN' | 'OUT'>('IN');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setType('IN');
      setAmount('');
      setReason('');
      setErrs({});
    }
  }, [open]);
  const move = useApiMutation<void>({
    resource: POS_RESOURCES,
    silentError: true,
    mutationFn: () => api(`/pos/sessions/${session.id}/cash-movements`, { method: 'POST', body: { type, amount: amount.trim(), reason: reason.trim() } }),
    successMessage: t('shift.toast.movement'),
    onSuccess: () => onOpenChange(false),
  });
  const submit = () => {
    const e: Record<string, string> = {};
    const a = parseScaled(amount);
    if (a === null || a <= 0n) e.amount = tc('errors.invalidAmount');
    else if (type === 'OUT' && a > scaledOrZero(session.cash.expectedCash)) e.amount = t('shift.errors.drawerShort', { cash: formatMoney(session.cash.expectedCash, currency) });
    if (!reason.trim()) e.reason = tc('errors.required');
    setErrs(e);
    if (!Object.keys(e).length) move.mutate();
  };
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('shift.movementTitle')}
      description={t('shift.movementDesc', { cash: formatMoney(session.cash.expectedCash, currency) })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button onClick={submit} disabled={move.isPending}>
            {t('shift.movementSave')}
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
        <Field id="mv-type" label={tc('fields.type')} required>
          {(aria) => (
            <Select {...aria} value={type} onChange={(e) => setType(e.target.value as 'IN' | 'OUT')}>
              <option value="IN">{t('shift.paidIn')}</option>
              <option value="OUT">{t('shift.paidOut')}</option>
            </Select>
          )}
        </Field>
        <Field id="mv-amount" label={tc('fields.amount')} required error={errs.amount}>
          {(aria) => <Input {...aria} inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field id="mv-reason" label={t('shift.reason')} required error={errs.reason}>
          {(aria) => <Input {...aria} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        {move.error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
            {message(move.error)}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

/** Close the shift: count the cash, see the variance, then the Z-report. */
export function CloseShiftSheet({ open, onOpenChange, session, currency, onClosed }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; currency: string; onClosed: (s: Session) => void }) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) {
      setCounted('');
      setNotes('');
      setErr('');
    }
  }, [open]);
  const parsed = parseScaled(counted);
  const variance = parsed === null ? null : parsed - scaledOrZero(session.cash.expectedCash);
  const close = useApiMutation<void, Session>({
    resource: POS_RESOURCES,
    silentError: true,
    mutationFn: () => api<Session>(`/pos/sessions/${session.id}/close`, { method: 'POST', body: { countedCash: counted.trim(), notes: notes.trim() || undefined } }),
    successMessage: t('shift.toast.closed'),
    onSuccess: (s) => {
      onOpenChange(false);
      onClosed(s);
    },
  });
  const submit = () => {
    if (parsed === null) return setErr(tc('errors.invalidAmount'));
    setErr('');
    close.mutate();
  };
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('shift.closeTitle')}
      description={t('shift.closeDesc')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button variant="danger" onClick={submit} disabled={close.isPending}>
            {t('shift.closeConfirm')}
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
        <dl className="space-y-1.5 rounded-xl bg-surface-sunken p-4 text-sm">
          <Line label={t('z.opening')} value={formatMoney(session.cash.openingCash, currency)} />
          <Line label={t('z.cashSales')} value={formatMoney(session.cash.cashSales, currency)} />
          <Line label={t('z.cashRefunds')} value={`-${formatMoney(session.cash.cashRefunds, currency)}`} />
          <Line label={t('z.paidIn')} value={formatMoney(session.cash.cashIn, currency)} />
          <Line label={t('z.paidOut')} value={`-${formatMoney(session.cash.cashOut, currency)}`} />
          <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
            <dt>{t('z.expected')}</dt>
            <dd className="tabular">{formatMoney(session.cash.expectedCash, currency)}</dd>
          </div>
        </dl>
        <Field id="close-counted" label={t('shift.counted')} required error={err} hint={t('shift.countedHint')}>
          {(aria) => <Input {...aria} inputMode="decimal" autoFocus className="tabular h-14 text-right text-2xl" value={counted} onChange={(e) => setCounted(e.target.value)} />}
        </Field>
        <div aria-live="polite" className={cn('rounded-xl p-3 text-center text-sm font-semibold', variance === null ? 'bg-surface-sunken text-muted-foreground' : variance === 0n ? 'bg-success-soft' : 'bg-warning-soft')}>
          {variance === null ? t('shift.varianceEmpty') : variance === 0n ? t('shift.varianceZero') : variance > 0n ? t('shift.varianceOver', { amount: formatMoney(scaledToString(variance), currency) }) : t('shift.varianceShort', { amount: formatMoney(scaledToString(-variance), currency) })}
        </div>
        <Field id="close-notes" label={tc('fields.notes')} optionalText={tc('fields.none')}>
          {(aria) => <Textarea {...aria} rows={2} value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
        {close.error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
            {message(close.error)}
          </p>
        ) : null}
      </form>
    </FormSheet>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}

/** Z-report: shown when a shift closes and on demand; printable. */
export function ZReportDialog({ open, onOpenChange, session, currency, locale }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session | null; currency: string; locale: string }) {
  const t = useTranslations('bo.pos');
  if (!session) return null;
  const m = (v: string) => formatMoney(v, currency);
  const variance = session.cash.variance;
  const print = () => {
    const rows = (pairs: [string, string][]) => pairs.map(([a, b]) => `<tr><td>${escapeHtml(a)}</td><td class="n">${escapeHtml(b)}</td></tr>`).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(t('z.title'))}</title><style>@page{size:80mm auto;margin:0}body{margin:0;padding:4mm;width:80mm;font:12px/1.35 ui-monospace,'Courier New',monospace;color:#000}h1{font-size:14px;text-align:center;margin:0 0 4px}table{width:100%;border-collapse:collapse}td{padding:1px 0}td.n{text-align:right}hr{border:0;border-top:1px dashed #000;margin:6px 0}</style></head><body>
<h1>${escapeHtml(t('z.title'))}</h1><div style="text-align:center">${escapeHtml(session.register.name)}</div><hr>
<table>${rows([[t('z.opened'), dt(session.openedAt, locale)], [t('z.closed'), dt(session.closedAt, locale)], [t('z.cashier'), session.openedByName ?? '-']])}</table><hr>
<table>${rows([[t('z.salesCount'), String(session.sales.count)], [t('z.subtotal'), m(session.sales.subtotal)], [t('z.discounts'), `-${m(session.sales.discounts)}`], [t('z.tax'), m(session.sales.tax)], [t('z.totalSales'), m(session.sales.total)], [t('z.refunds'), `-${m(session.refunds)}`]])}</table><hr>
<table>${rows(session.tenders.map((x) => [t(`method.${x.method}` as 'method.CASH'), m(x.net)] as [string, string]))}</table><hr>
<table>${rows([[t('z.opening'), m(session.cash.openingCash)], [t('z.cashSales'), m(session.cash.cashSales)], [t('z.cashRefunds'), `-${m(session.cash.cashRefunds)}`], [t('z.paidIn'), m(session.cash.cashIn)], [t('z.paidOut'), `-${m(session.cash.cashOut)}`], [t('z.expected'), m(session.cash.expectedCash)], [t('z.counted'), session.cash.countedCash ? m(session.cash.countedCash) : '-'], [t('z.variance'), variance ? m(variance) : '-']])}</table>
</body></html>`;
    printHtml(html);
  };
  return (
    <PosDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('z.title')}
      description={`${session.register.name} - ${dt(session.openedAt, locale)}`}
      size="lg"
      footer={
        <>
          <Button variant="outline" size="lg" onClick={print}>
            <Printer className="h-5 w-5" aria-hidden="true" />
            {t('receipt.print')}
          </Button>
          <Button size="lg" onClick={() => onOpenChange(false)}>
            {t('z.done')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <section aria-labelledby="z-sales">
          <h3 id="z-sales" className="mb-2 font-semibold">
            {t('z.sales')}
          </h3>
          <dl className="space-y-1 text-sm">
            <Line label={t('z.salesCount')} value={String(session.sales.count)} />
            <Line label={t('z.subtotal')} value={m(session.sales.subtotal)} />
            <Line label={t('z.discounts')} value={`-${m(session.sales.discounts)}`} />
            <Line label={t('z.tax')} value={m(session.sales.tax)} />
            <Line label={t('z.totalSales')} value={m(session.sales.total)} />
            <Line label={t('z.refunds')} value={`-${m(session.refunds)}`} />
            <Line label={t('z.netCollected')} value={m(session.netCollected)} />
          </dl>
          <h3 className="mb-2 mt-4 font-semibold">{t('z.tenders')}</h3>
          <dl className="space-y-1 text-sm">
            {session.tenders.length === 0 ? <p className="text-muted-foreground">{t('z.noTenders')}</p> : null}
            {session.tenders.map((x) => (
              <Line key={x.method} label={`${t(`method.${x.method}` as 'method.CASH')} (${x.count})`} value={m(x.net)} />
            ))}
          </dl>
        </section>
        <section aria-labelledby="z-cash">
          <h3 id="z-cash" className="mb-2 font-semibold">
            {t('z.cash')}
          </h3>
          <dl className="space-y-1 text-sm">
            <Line label={t('z.opening')} value={m(session.cash.openingCash)} />
            <Line label={t('z.cashSales')} value={m(session.cash.cashSales)} />
            <Line label={t('z.cashRefunds')} value={`-${m(session.cash.cashRefunds)}`} />
            <Line label={t('z.paidIn')} value={m(session.cash.cashIn)} />
            <Line label={t('z.paidOut')} value={`-${m(session.cash.cashOut)}`} />
            <Line label={t('z.expected')} value={m(session.cash.expectedCash)} />
            {session.cash.countedCash !== null ? <Line label={t('z.counted')} value={m(session.cash.countedCash)} /> : null}
            {variance !== null ? (
              <div className={cn('flex justify-between gap-3 rounded-lg p-2 font-bold', scaledOrZero(variance.replace('-', '')) === 0n ? 'bg-success-soft' : 'bg-warning-soft')}>
                <dt>{t('z.variance')}</dt>
                <dd className="tabular">{m(variance)}</dd>
              </div>
            ) : null}
          </dl>
          {session.movements.length ? (
            <>
              <h3 className="mb-2 mt-4 font-semibold">{t('z.movements')}</h3>
              <ul className="space-y-1 text-sm">
                {session.movements.map((x) => (
                  <li key={x.id} className="flex justify-between gap-3">
                    <span>
                      {x.type === 'IN' ? t('shift.paidIn') : t('shift.paidOut')}: {x.reason}
                    </span>
                    <span className="tabular">{x.type === 'IN' ? '' : '-'}{m(x.amount)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      </div>
    </PosDialog>
  );
}

