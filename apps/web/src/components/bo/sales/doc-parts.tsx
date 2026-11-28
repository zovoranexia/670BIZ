'use client';

import { useTranslations } from 'next-intl';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useFmt, type DocLine } from './sales-shared';

export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

export function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={strong ? 'flex justify-between gap-3 border-t border-border pt-2 text-base font-bold' : 'flex justify-between gap-3'}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular">{value}</span>
    </div>
  );
}

/** Read-only line table with totals, used by quote, credit-note and recurring detail screens. */
export function LinesCard({
  lines,
  currency,
  totals,
}: {
  lines: Pick<DocLine, 'description' | 'quantity' | 'unitPrice' | 'discountPercent' | 'taxPercent' | 'lineTotal' | 'unit'>[];
  currency: string;
  totals?: { subtotal?: string; discount?: string; tax?: string; total: string };
}) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('form.lines')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-sm">
            <caption className="sr-only">{t('form.lines')}</caption>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 text-left font-semibold">
                  {tc('fields.description')}
                </th>
                <th scope="col" className="py-2 text-right font-semibold">
                  {tc('fields.quantity')}
                </th>
                <th scope="col" className="py-2 text-right font-semibold">
                  {tc('fields.price')}
                </th>
                <th scope="col" className="hidden py-2 text-right font-semibold sm:table-cell">
                  {tc('fields.tax')}
                </th>
                {lines.some((l) => l.lineTotal !== undefined) ? (
                  <th scope="col" className="py-2 text-right font-semibold">
                    {tc('fields.total')}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="py-2 pr-3">
                    {l.description}
                    {l.discountPercent && Number(l.discountPercent) > 0 ? <span className="ml-2 text-xs text-muted-foreground">(-{Number(l.discountPercent)}%)</span> : null}
                  </td>
                  <td className="tabular py-2 text-right">
                    {Number(l.quantity)} {l.unit ?? ''}
                  </td>
                  <td className="tabular py-2 text-right">{fmt.money(l.unitPrice, currency)}</td>
                  <td className="tabular hidden py-2 text-right sm:table-cell">{l.taxPercent ? `${Number(l.taxPercent)}%` : '-'}</td>
                  {l.lineTotal !== undefined ? <td className="tabular py-2 text-right font-medium">{fmt.money(l.lineTotal, currency)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {totals ? (
          <div className="ml-auto mt-4 w-full max-w-sm space-y-1.5 text-sm">
            {totals.subtotal ? <TotalRow label={t('form.subtotal')} value={fmt.money(totals.subtotal, currency)} /> : null}
            {totals.discount && Number(totals.discount) > 0 ? <TotalRow label={tc('fields.discount')} value={`-${fmt.money(totals.discount, currency)}`} /> : null}
            {totals.tax ? <TotalRow label={tc('fields.tax')} value={fmt.money(totals.tax, currency)} /> : null}
            <TotalRow strong label={tc('fields.total')} value={fmt.money(totals.total, currency)} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
