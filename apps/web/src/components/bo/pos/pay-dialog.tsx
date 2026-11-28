'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { useErrorMessage } from '@/components/bo';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/format';
import { parseScaled, scaledOrZero, scaledToString } from '../sales/money';
import { PosDialog } from './pos-ui';
import { quickCash, TENDER_METHODS, trim4, type TenderMethod } from './pos-shared';

export interface TenderInput {
  method: TenderMethod;
  amount: string;
  reference?: string;
  bankAccountId?: string;
}
interface Row {
  id: number;
  method: TenderMethod;
  amount: string;
  reference: string;
  bankAccountId: string;
}
export interface PayAccount {
  id: string;
  name: string;
  type: string;
  isDefault: boolean;
}

let rowSeq = 0;

/** Split-tender checkout: the same rules as the server (non-cash is exact, only cash may exceed the total and returns change). */
export function PayDialog({
  open,
  onOpenChange,
  total,
  currency,
  accounts,
  pending,
  error,
  online,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Total due as a 4-dp string. */
  total: string;
  currency: string;
  accounts: PayAccount[];
  pending: boolean;
  error: unknown;
  online: boolean;
  onConfirm: (tenders: TenderInput[]) => void;
}) {
  const t = useTranslations('bo.pos');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const money = (v: bigint) => formatMoney(scaledToString(v), currency);
  const due = scaledOrZero(total);
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    if (open) setRows([{ id: ++rowSeq, method: 'CASH', amount: '', reference: '', bankAccountId: '' }]);
  }, [open]);

  const calc = useMemo(() => {
    let cash = 0n;
    let nonCash = 0n;
    let invalid = false;
    for (const r of rows) {
      const a = parseScaled(r.amount);
      if (r.amount.trim() !== '' && (a === null || a <= 0n)) invalid = true;
      const v = a ?? 0n;
      if (r.method === 'CASH') cash += v;
      else nonCash += v;
    }
    const cashDue = due - nonCash;
    const tendered = cash + nonCash;
    const nonCashTooMuch = nonCash > due;
    const cashNotNeeded = !nonCashTooMuch && cashDue === 0n && cash > 0n;
    const covered = !nonCashTooMuch && !cashNotNeeded && cash >= (cashDue > 0n ? cashDue : 0n) && tendered >= due && tendered > 0n;
    const change = covered && cash > cashDue ? cash - cashDue : 0n;
    const remaining = due - tendered > 0n ? due - tendered : 0n;
    return { cash, nonCash, tendered, remaining, change, nonCashTooMuch, cashNotNeeded, valid: covered && !invalid && rows.every((r) => r.amount.trim() !== '') };
  }, [rows, due]);

  const patch = (id: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const fillRemaining = (id: number) => {
    const others = rows.filter((r) => r.id !== id).reduce((s, r) => s + scaledOrZero(r.amount), 0n);
    const left = due - others;
    patch(id, { amount: left > 0n ? trim4(scaledToString(left)) : '' });
  };
  const cashRow = rows.find((r) => r.method === 'CASH');
  const submit = () => {
    if (!calc.valid || pending) return;
    onConfirm(rows.map((r) => ({ method: r.method, amount: r.amount.trim(), ...(r.reference.trim() ? { reference: r.reference.trim() } : {}), ...(r.bankAccountId ? { bankAccountId: r.bankAccountId } : {}) })));
  };

  return (
    <PosDialog
      open={open}
      onOpenChange={(o) => (pending ? undefined : onOpenChange(o))}
      title={t('pay.title')}
      description={t('pay.desc')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={() => onOpenChange(false)} disabled={pending}>
            {tc('actions.cancel')}
          </Button>
          <Button size="lg" onClick={submit} disabled={!calc.valid || pending || !online}>
            {pending ? t('pay.processing') : t('pay.confirm', { total: money(due) })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3 text-center" aria-live="polite">
          <div className="rounded-xl bg-surface-sunken p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('pay.total')}</p>
            <p className="tabular font-display text-2xl font-extrabold">{money(due)}</p>
          </div>
          <div className="rounded-xl bg-surface-sunken p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('pay.tendered')}</p>
            <p className="tabular font-display text-2xl font-extrabold">{money(calc.tendered)}</p>
          </div>
          <div className={cn('rounded-xl p-3', calc.remaining > 0n ? 'bg-warning-soft' : 'bg-success-soft')}>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{calc.remaining > 0n ? t('pay.remaining') : t('pay.change')}</p>
            <p className="tabular font-display text-2xl font-extrabold">{money(calc.remaining > 0n ? calc.remaining : calc.change)}</p>
          </div>
        </div>

        {cashRow ? (
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('pay.quickCash')}</p>
            <div className="flex flex-wrap gap-2">
              {quickCash(due - calc.nonCash > 0n ? due - calc.nonCash : 0n).map((v, i) => (
                <Button key={v} type="button" variant={i === 0 ? 'primary' : 'outline'} className="h-12 min-w-[5.5rem] text-base" onClick={() => patch(cashRow.id, { amount: trim4(v) })}>
                  {i === 0 ? t('pay.exact') : formatMoney(v, currency)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <ul className="space-y-3" aria-label={t('pay.tenders')}>
          {rows.map((r, i) => (
            <li key={r.id} className="rounded-xl border border-border p-3">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-12">
                <div className="md:col-span-4">
                  <Label htmlFor={`tender-m-${r.id}`} className="text-xs">
                    {t('pay.method')}
                  </Label>
                  <Select id={`tender-m-${r.id}`} className="h-12 text-base" value={r.method} onChange={(e) => patch(r.id, { method: e.target.value as TenderMethod })}>
                    {TENDER_METHODS.map((m) => (
                      <option key={m} value={m} disabled={m === 'CASH' && rows.some((x) => x.id !== r.id && x.method === 'CASH')}>
                        {t(`method.${m}` as 'method.CASH')}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="md:col-span-5">
                  <Label htmlFor={`tender-a-${r.id}`} className="text-xs">
                    {t('pay.amount')}
                  </Label>
                  <div className="flex gap-2">
                    <Input id={`tender-a-${r.id}`} inputMode="decimal" autoFocus={i === 0} className="tabular h-12 text-right text-lg" value={r.amount} onChange={(e) => patch(r.id, { amount: e.target.value })} aria-invalid={r.amount.trim() !== '' && parseScaled(r.amount) === null} />
                    <Button type="button" variant="outline" className="h-12" onClick={() => fillRemaining(r.id)}>
                      {t('pay.fill')}
                    </Button>
                  </div>
                </div>
                <div className="flex items-end md:col-span-3">
                  {rows.length > 1 ? (
                    <Button type="button" variant="ghost" className="h-12 text-danger" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} aria-label={t('pay.removeTender', { n: i + 1 })}>
                      <Trash2 className="h-5 w-5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
                {r.method !== 'CASH' ? (
                  <>
                    <div className="col-span-2 md:col-span-6">
                      <Label htmlFor={`tender-r-${r.id}`} className="text-xs">
                        {t('pay.reference')}
                      </Label>
                      <Input id={`tender-r-${r.id}`} className="h-11" maxLength={120} value={r.reference} onChange={(e) => patch(r.id, { reference: e.target.value })} />
                    </div>
                    {accounts.length > 1 ? (
                      <div className="col-span-2 md:col-span-6">
                        <Label htmlFor={`tender-b-${r.id}`} className="text-xs">
                          {t('pay.account')}
                        </Label>
                        <Select id={`tender-b-${r.id}`} className="h-11" value={r.bankAccountId} onChange={(e) => patch(r.id, { bankAccountId: e.target.value })}>
                          <option value="">{t('pay.defaultAccount')}</option>
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        {rows.length < TENDER_METHODS.length ? (
          <Button type="button" variant="outline" onClick={() => setRows((rs) => [...rs, { id: ++rowSeq, method: rs.some((x) => x.method === 'CASH') ? 'CARD' : 'CASH', amount: '', reference: '', bankAccountId: '' }])}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('pay.addTender')}
          </Button>
        ) : null}

        <div aria-live="assertive" className="space-y-2">
          {calc.nonCashTooMuch ? <p className="rounded-lg bg-danger-soft p-3 text-sm font-medium text-danger">{t('pay.errors.nonCashTooMuch')}</p> : null}
          {calc.cashNotNeeded ? <p className="rounded-lg bg-danger-soft p-3 text-sm font-medium text-danger">{t('pay.errors.cashNotNeeded')}</p> : null}
          {!online ? <p className="rounded-lg bg-warning-soft p-3 text-sm font-medium">{t('offline.payBlocked')}</p> : null}
          {error ? (
            <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
              {message(error)} {t('pay.cartKept')}
            </p>
          ) : null}
        </div>
      </div>
    </PosDialog>
  );
}
