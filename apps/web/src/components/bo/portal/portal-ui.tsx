'use client';

import { useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { StatusBadge } from '@/components/bo/states';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { DocLine } from './portal-api';

/** Locale-aware formatters bound to the active UI language. Dates arrive as YYYY-MM-DD or ISO timestamps. */
export function useFormatters() {
  const locale = useLocale();
  return {
    date: (v: string | null | undefined) => (v ? formatDate(v.length === 10 ? `${v}T00:00:00Z` : v, locale) : '-'),
    dateTime: (v: string | null | undefined) => (v ? formatDateTime(v, locale) : '-'),
    money: (amount: string, currency: string) => formatMoney(amount, currency),
  };
}

const INVOICE_STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID'] as const;
const QUOTE_STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CONVERTED'] as const;
const TICKET_STATUSES = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED'] as const;
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
const METHODS = ['CASH', 'BANK_TRANSFER', 'CARD', 'STRIPE', 'PAYPAL', 'LOCAL_QR', 'E_WALLET', 'CHEQUE', 'CREDIT_NOTE', 'OTHER'] as const;
const SOURCES = ['MANUAL', 'OPENING_BALANCE', 'INVOICE', 'CREDIT_NOTE', 'PAYMENT', 'REVERSAL'] as const;

const known = <T extends readonly string[]>(list: T, v: string): v is T[number] => (list as readonly string[]).includes(v);

/** Status shown as text AND colour; an open invoice past its due date reads "Overdue" even if the nightly job has not flipped it yet. */
export function InvoiceStatusBadge({ status, overdue }: { status: string; overdue?: boolean }) {
  const t = useTranslations('bo.portal.invoiceStatus');
  const effective = overdue && status !== 'OVERDUE' && status !== 'PAID' && status !== 'VOID' ? 'OVERDUE' : status;
  return <StatusBadge status={effective} label={known(INVOICE_STATUSES, effective) ? t(effective) : effective} />;
}

export function QuoteStatusBadge({ status }: { status: string }) {
  const t = useTranslations('bo.portal.quoteStatus');
  return <StatusBadge status={status} label={known(QUOTE_STATUSES, status) ? t(status) : status} />;
}

export function TicketStatusBadge({ status }: { status: string }) {
  const t = useTranslations('bo.portal.ticketStatus');
  return <StatusBadge status={status} label={known(TICKET_STATUSES, status) ? t(status) : status} />;
}

export function usePriorityLabel() {
  const t = useTranslations('bo.portal.priority');
  return (p: string) => (known(PRIORITIES, p) ? t(p) : p);
}
export function useMethodLabel() {
  const t = useTranslations('bo.portal.method');
  return (m: string) => (known(METHODS, m) ? t(m) : t('OTHER'));
}
export function useSourceLabel() {
  const t = useTranslations('bo.portal.source');
  return (s: string) => (known(SOURCES, s) ? t(s) : t('OTHER'));
}

export const PRIORITY_VALUES = PRIORITIES;
export const TICKET_STATUS_VALUES = TICKET_STATUSES;

/** Inline status message (announced politely to screen readers). */
export function Notice({ tone = 'info', children, className }: { tone?: 'info' | 'success' | 'warning' | 'danger'; children: React.ReactNode; className?: string }) {
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;
  const cls = { info: 'border-info/30 bg-info-soft text-info', success: 'border-success/30 bg-success-soft text-success', warning: 'border-warning/30 bg-warning-soft text-warning', danger: 'border-danger/30 bg-danger-soft text-danger' }[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex items-start gap-2.5 rounded-xl border p-3.5 text-sm font-medium', cls, className)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** One label/value pair of a detail header. */
export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium">{children}</dd>
    </div>
  );
}

const trimZeros = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/** Quantity / percent strings arrive with 4 decimals; show them without trailing zeros. */
export const plainNumber = trimZeros;

/** Invoice / quote lines table (shared). Scrolls horizontally on phones. */
export function DocLinesTable({ lines, currency, caption, labels }: { lines: DocLine[]; currency: string; caption: string; labels: { description: string; quantity: string; unitPrice: string; discount: string; tax: string; lineTotal: string } }) {
  const f = useFormatters();
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full min-w-[34rem] border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2.5 text-left font-semibold">{labels.description}</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">{labels.quantity}</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">{labels.unitPrice}</th>
            <th scope="col" className="hidden px-3 py-2.5 text-right font-semibold sm:table-cell">{labels.discount}</th>
            <th scope="col" className="hidden px-3 py-2.5 text-right font-semibold sm:table-cell">{labels.tax}</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">{labels.lineTotal}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {lines.map((l) => (
            <tr key={l.position}>
              <td className="px-3 py-2.5 align-top">{l.description}</td>
              <td className="tabular px-3 py-2.5 text-right align-top">
                {plainNumber(l.quantity)}
                {l.unit ? ` ${l.unit}` : ''}
              </td>
              <td className="tabular px-3 py-2.5 text-right align-top">{f.money(l.unitPrice, currency)}</td>
              <td className="tabular hidden px-3 py-2.5 text-right align-top sm:table-cell">{Number(l.discountPercent) ? `${plainNumber(l.discountPercent)}%` : '-'}</td>
              <td className="tabular hidden px-3 py-2.5 text-right align-top sm:table-cell">{Number(l.taxPercent) ? `${plainNumber(l.taxPercent)}%` : '-'}</td>
              <td className="tabular px-3 py-2.5 text-right align-top font-medium">{f.money(l.lineTotal, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Right-aligned totals block. `strong` rows are emphasised. */
export function Totals({ rows }: { rows: { label: string; value: string; strong?: boolean; tone?: 'danger' | 'success' }[] }) {
  return (
    <dl className="ml-auto w-full max-w-xs space-y-1.5 text-sm">
      {rows.map((r) => (
        <div key={r.label} className={cn('flex items-baseline justify-between gap-4', r.strong && 'border-t border-border pt-2 text-base font-bold')}>
          <dt className={cn(!r.strong && 'text-muted-foreground')}>{r.label}</dt>
          <dd className={cn('tabular', r.tone === 'danger' && 'text-danger', r.tone === 'success' && 'text-success')}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Whole-page heading used by every portal screen. */
export function PortalHeading({ title, subtitle, actions, back }: { title: string; subtitle?: string; actions?: React.ReactNode; back?: React.ReactNode }) {
  return (
    <div className="mb-6">
      {back ? <div className="mb-2 print:hidden">{back}</div> : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-extrabold sm:text-3xl">{title}</h1>
          {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2 print:hidden">{actions}</div> : null}
      </div>
    </div>
  );
}
