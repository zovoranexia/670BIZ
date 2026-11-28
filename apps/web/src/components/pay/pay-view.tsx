'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, CreditCard, FileDown, Landmark, Lock, QrCode, Smartphone, Banknote, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandLoader } from '@/components/brand/brand-loader';
import { StatusBadge } from '@/components/hub/hub-ui';
import { api, ApiError } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';

interface PayInvoice {
  invoice: {
    number: string; status: string; issueDate: string; dueDate: string; currencyCode: string; reference: string | null; notes: string | null;
    subtotal: string; discountTotal: string; taxTotal: string; shippingAmount: string; total: string; amountPaid: string; balanceDue: string;
    lines: { description: string; quantity: string; unitPrice: string; taxPercent: string; lineTotal: string }[];
    customer: { name: string };
  };
  organization: { name: string; logoUrl: string | null; footer: string | null } | null;
  payable: boolean;
  methods: { id: string; provider: string; displayName: string; manual: boolean }[];
}
interface PayStart {
  transactionId: string;
  status: 'REQUIRES_ACTION' | 'PENDING_MANUAL';
  redirectUrl?: string;
  instructions?: Record<string, unknown>;
}

const ICONS: Record<string, typeof CreditCard> = { STRIPE: CreditCard, PAYPAL: Wallet, BANK_TRANSFER: Landmark, LOCAL_QR: QrCode, E_WALLET: Smartphone, CASH: Banknote };

/** Decimal strings from the API are exact; format for display only (never do arithmetic on them as floats). */
const money = (v: string, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(v));

export function PayView({ token }: { token: string }) {
  const t = useTranslations('pay');
  const th = useTranslations('hub.invoices');
  const locale = useLocale();
  const qc = useQueryClient();
  const params = useSearchParams();
  const [started, setStarted] = useState<PayStart | null>(null);

  const q = useQuery({
    queryKey: ['pay', token],
    queryFn: () => api<PayInvoice>(`/public/pay/${token}`, { auth: false }),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
    refetchInterval: (query) => (params.get('paid') && query.state.data?.invoice.status !== 'PAID' ? 3000 : false),
  });

  const pay = useMutation({
    mutationFn: (configId: string) => api<PayStart>(`/public/pay/${token}/pay`, { method: 'POST', auth: false, body: { configId } }),
    onSuccess: (res) => {
      if (res.redirectUrl) window.location.assign(res.redirectUrl);
      else setStarted(res);
      void qc.invalidateQueries({ queryKey: ['pay', token] });
    },
  });

  if (q.isLoading) return <div className="flex min-h-[40vh] items-center justify-center"><BrandLoader showLabel /></div>;
  if (q.isError) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return <div className="rounded-2xl border border-border bg-surface p-10 text-center"><h1 className="font-display text-xl font-extrabold">{notFound ? t('notFound') : t('error')}</h1></div>;
  }
  const { invoice: inv, organization: org, payable, methods } = q.data!;
  const paid = inv.status === 'PAID';
  const instructions = started?.instructions;

  return (
    <div className="relative rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
      {pay.isPending ? <BrandLoader variant="overlay" label={t('redirecting')} /> : null}

      {params.get('paid') && !paid ? <p role="status" className="mb-5 rounded-lg bg-info-soft px-4 py-3 text-sm font-medium text-info">{t('confirming')}</p> : null}
      {params.get('cancelled') && payable ? <p role="status" className="mb-5 rounded-lg bg-warning-soft px-4 py-3 text-sm font-medium text-warning">{t('cancelled')}</p> : null}
      {paid ? (
        <div role="status" className="mb-5 flex items-center gap-3 rounded-lg bg-success-soft px-4 py-3 text-sm font-semibold text-success">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> {t('paidThanks')}
        </div>
      ) : null}

      <div className="flex items-start justify-between gap-4">
        <div>
          {org ? <p className="text-sm font-semibold text-muted-foreground">{org.name}</p> : null}
          <p className="mt-1 text-sm text-muted-foreground">{th('number')}</p>
          <h1 className="font-mono text-2xl font-extrabold">{inv.number}</h1>
        </div>
        <StatusBadge status={inv.status} label={th(`statusValues.${inv.status as 'PAID'}` as never)} />
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">{t('billedTo')}</dt><dd className="font-semibold">{inv.customer.name}</dd></div>
        <div className="text-right"><dt className="text-xs text-muted-foreground">{th('due')}</dt><dd className="font-semibold">{formatDate(inv.dueDate, locale)}</dd></div>
      </dl>

      <div className="mt-6 overflow-x-auto rounded-xl border border-border">
        <table className="w-full min-w-[420px] text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr><th scope="col" className="px-4 py-2.5">{t('description')}</th><th scope="col" className="px-4 py-2.5 text-right">{t('qty')}</th><th scope="col" className="px-4 py-2.5 text-right">{th('amount')}</th></tr>
          </thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i} className="border-t border-border"><td className="px-4 py-2.5">{l.description}</td><td className="tabular px-4 py-2.5 text-right">{Number(l.quantity)}</td><td className="tabular px-4 py-2.5 text-right">{money(l.lineTotal, inv.currencyCode)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className="ml-auto mt-4 w-full max-w-xs space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-muted-foreground">{t('subtotal')}</dt><dd className="tabular">{money(inv.subtotal, inv.currencyCode)}</dd></div>
        {Number(inv.taxTotal) ? <div className="flex justify-between"><dt className="text-muted-foreground">{t('tax')}</dt><dd className="tabular">{money(inv.taxTotal, inv.currencyCode)}</dd></div> : null}
        <div className="flex justify-between"><dt className="text-muted-foreground">{th('amount')}</dt><dd className="tabular">{money(inv.total, inv.currencyCode)}</dd></div>
        {Number(inv.amountPaid) ? <div className="flex justify-between"><dt className="text-muted-foreground">{t('paid')}</dt><dd className="tabular">-{money(inv.amountPaid, inv.currencyCode)}</dd></div> : null}
        <div className="flex justify-between border-t border-border pt-2 text-base font-extrabold"><dt>{th('balance')}</dt><dd className="tabular text-brand-primary">{money(inv.balanceDue, inv.currencyCode)}</dd></div>
      </dl>

      {instructions ? (
        <div className="mt-6 rounded-xl border border-brand-primary bg-brand-tint p-5">
          <h2 className="font-display text-lg font-extrabold">{t('instructions')}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('afterTransfer')}</p>
          <dl className="mt-4 space-y-1.5 text-sm">
            {Object.entries(instructions).filter(([, v]) => ['string', 'number'].includes(typeof v) && String(v)).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4"><dt className="capitalize text-muted-foreground">{k.replace(/([A-Z_])/g, ' $1').toLowerCase()}</dt><dd className="font-semibold break-all">{String(v)}</dd></div>
            ))}
          </dl>
        </div>
      ) : payable ? (
        <section className="mt-8" aria-labelledby="pay-methods">
          <h2 id="pay-methods" className="text-sm font-bold">{t('chooseMethod')}</h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {methods.map((m) => {
              const Icon = ICONS[m.provider] ?? CreditCard;
              return (
                <li key={m.id}>
                  <button type="button" onClick={() => pay.mutate(m.id)} disabled={pay.isPending} className={cn('flex w-full items-center gap-3 rounded-xl border border-border px-4 py-3 text-left text-sm font-semibold transition-colors hover:border-brand-primary hover:bg-brand-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50')}>
                    <Icon className="h-5 w-5 text-brand-primary" aria-hidden="true" /> {m.displayName}
                  </button>
                </li>
              );
            })}
          </ul>
          {pay.isError ? <p role="alert" className="mt-3 text-sm font-medium text-danger">{t('error')}</p> : null}
          {!methods.length ? <p className="mt-3 text-sm text-muted-foreground">{t('noMethods')}</p> : null}
        </section>
      ) : null}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Button asChild variant="outline" size="lg">
          <a href={`/api/public/pay/${token}/pdf`} download><FileDown className="h-4 w-4" aria-hidden="true" />{th('pdf')}</a>
        </Button>
      </div>
      <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground"><Lock className="h-3.5 w-3.5" aria-hidden="true" />{t('secure')}</p>
      {org?.footer ? <p className="mt-3 text-xs text-muted-foreground">{org.footer}</p> : null}
    </div>
  );
}
