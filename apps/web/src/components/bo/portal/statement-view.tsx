'use client';

import { useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Download, Printer } from 'lucide-react';
import { EmptyState, ErrorState, Skeleton, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { formatDate } from '@/lib/format';
import { Notice, PortalHeading, useFormatters, useSourceLabel } from './portal-ui';
import { PORTAL, type PortalMe, type StatementData } from './portal-api';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = () => iso(new Date());
const yearAgo = () => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return iso(d);
};

/** RFC 4180 field with spreadsheet-formula neutralisation for text cells. */
const csvCell = (v: string) => {
  const safe = /^[=+\-@]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function PortalStatementView() {
  const t = useTranslations('bo.portal.statement');
  const locale = useLocale();
  const uid = useId();
  const f = useFormatters();
  const sourceLabel = useSourceLabel();
  const me = useResource<PortalMe>(PORTAL, '/portal/me');
  const contacts = me.data?.contacts ?? [];

  const [form, setForm] = useState({ contactId: '', from: yearAgo(), to: today() });
  const [applied, setApplied] = useState(form);
  const invalid = form.from > form.to;

  // The select shows the first contact (by name) when nothing was chosen, so ask for exactly that one: the API's own default is a different order.
  const contactId = applied.contactId || contacts[0]?.id;
  const qs = new URLSearchParams({ from: applied.from, to: applied.to, ...(contactId ? { contactId } : {}) }).toString();
  const stmt = useResource<StatementData>(PORTAL, me.data ? `/portal/statement?${qs}` : null);
  const s = stmt.data;

  const money = (v: string) => (Number(v) === 0 ? '' : f.money(v, s?.currency ?? 'USD'));

  const exportCsv = () => {
    if (!s) return;
    const rows = [
      [t('date'), t('entry'), t('type'), t('description'), t('debit'), t('credit'), t('balance')],
      [s.from, '', '', t('opening'), '', '', s.openingBalance],
      ...s.lines.map((l) => [l.date, l.entryNumber, sourceLabel(l.source), l.memo ?? '', l.debit, l.credit, l.balance]),
      [s.to, '', '', t('closing'), '', '', s.closingBalance],
    ];
    const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `statement-${s.from}-${s.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <>
      <PortalHeading
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Button variant="outline" onClick={exportCsv} disabled={!s}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('exportCsv')}
            </Button>
            <Button variant="outline" onClick={() => window.print()} disabled={!s}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              {t('print')}
            </Button>
          </>
        }
      />

      <form
        className="mb-5 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4 print:hidden"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) setApplied(form);
        }}
      >
        {contacts.length > 1 ? (
          <Field id={`${uid}-contact`} label={t('contact')} className="min-w-[12rem] flex-1">
            {(aria) => (
              <Select {...aria} value={form.contactId || contacts[0]!.id} onChange={(e) => setForm({ ...form, contactId: e.target.value })}>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field id={`${uid}-from`} label={t('from')}>
          {(aria) => <Input {...aria} type="date" value={form.from} max={form.to} onChange={(e) => setForm({ ...form, from: e.target.value })} required />}
        </Field>
        <Field id={`${uid}-to`} label={t('to')}>
          {(aria) => <Input {...aria} type="date" value={form.to} min={form.from} onChange={(e) => setForm({ ...form, to: e.target.value })} required />}
        </Field>
        <Button type="submit" disabled={invalid}>
          {t('show')}
        </Button>
        {invalid ? (
          <p role="alert" className="basis-full text-xs font-medium text-danger">
            {t('invalidRange')}
          </p>
        ) : null}
      </form>

      <div aria-live="polite">
        {stmt.error && !s ? (
          <ErrorState error={stmt.error} onRetry={() => void stmt.refetch()} />
        ) : !s ? (
          <div className="space-y-2">
            <Skeleton className="h-8 w-72" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <section>
            <div className="mb-3">
              <h2 className="font-display text-lg font-bold">{s.contact.name}</h2>
              <p className="text-sm text-muted-foreground">
                {t('period', { from: formatDate(`${s.from}T00:00:00Z`, locale), to: formatDate(`${s.to}T00:00:00Z`, locale) })}
              </p>
              <p className="hidden text-xs text-muted-foreground print:block">{t('generated', { date: formatDate(new Date(), locale) })}</p>
            </div>
            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full min-w-[40rem] border-collapse text-sm">
                <caption className="sr-only">{t('caption', { name: s.contact.name, from: s.from, to: s.to })}</caption>
                <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('date')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('type')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('description')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('debit')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('credit')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('balance')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  <tr className="bg-surface-sunken/50 font-semibold">
                    <td className="px-3 py-2.5" colSpan={5}>
                      {t('opening')}
                    </td>
                    <td className="tabular px-3 py-2.5 text-right">{f.money(s.openingBalance, s.currency)}</td>
                  </tr>
                  {s.lines.map((l, i) => (
                    <tr key={`${l.entryNumber}-${i}`}>
                      <td className="whitespace-nowrap px-3 py-2.5">{f.date(l.date)}</td>
                      <td className="px-3 py-2.5">
                        {sourceLabel(l.source)}
                        <span className="ml-1.5 text-xs text-muted-foreground">{l.entryNumber}</span>
                      </td>
                      <td className="px-3 py-2.5">{l.memo ?? ''}</td>
                      <td className="tabular px-3 py-2.5 text-right">{money(l.debit)}</td>
                      <td className="tabular px-3 py-2.5 text-right">{money(l.credit)}</td>
                      <td className="tabular px-3 py-2.5 text-right font-medium">{f.money(l.balance, s.currency)}</td>
                    </tr>
                  ))}
                  <tr className="bg-surface-sunken/50 font-bold">
                    <td className="px-3 py-2.5" colSpan={5}>
                      {t('closing')}
                    </td>
                    <td className="tabular px-3 py-2.5 text-right">{f.money(s.closingBalance, s.currency)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {!s.lines.length ? (
              <div className="mt-4">
                <EmptyState title={t('empty')}>{t('emptyBody')}</EmptyState>
              </div>
            ) : null}
            <div className="mt-3">
              <Notice tone="info">{t('balanceHint')}</Notice>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
