'use client';

import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { formatMoney } from '@/lib/format';
import type { Product } from '../inventory/inventory-shared';
import { ProductCombobox } from '../inventory/product-combobox';
import { previewLine, previewTotals, scaledToString } from './money';
import type { PurchasingLookups } from './purchases-shared';

export interface DocLine {
  key: number;
  product: Product | null;
  description: string;
  quantity: string;
  unitCost: string;
  taxRateId: string;
  accountId: string;
}
let seq = 0;
export const blankLine = (): DocLine => ({ key: ++seq, product: null, description: '', quantity: '1', unitCost: '', taxRateId: '', accountId: '' });
export const lineFrom = (l: Partial<DocLine>): DocLine => ({ ...blankLine(), ...l });

const AMOUNT = /^\d+(\.\d{1,4})?$/;
export const validLine = (l: DocLine, needDescription = true): boolean => (!!l.product || !needDescription || !!l.description.trim()) && AMOUNT.test(l.quantity) && Number(l.quantity) > 0 && AMOUNT.test(l.unitCost);

/** Totals computed with the same rounding as the API, for the live footer. */
export function totalsOf(lines: DocLine[], taxRates: PurchasingLookups['taxRates']) {
  const pctOf = (id: string) => taxRates.find((t) => t.id === id)?.ratePercent ?? '0';
  const t = previewTotals(lines.map((l) => previewLine(l.quantity, l.unitCost, pctOf(l.taxRateId))));
  return { subtotal: scaledToString(t.subtotal), tax: scaledToString(t.tax), total: scaledToString(t.total) };
}

/**
 * Editable lines for purchase orders and bills: product (optional), description, quantity, unit cost, tax,
 * and (bills) the debit account. Choosing a product pre-fills description, cost and tax.
 */
export function DocLinesEditor({
  lines,
  setLines,
  lookups,
  currency,
  withAccount,
  errors,
  disabled,
}: {
  lines: DocLine[];
  setLines: (f: (cur: DocLine[]) => DocLine[]) => void;
  lookups: PurchasingLookups | undefined;
  currency: string;
  withAccount?: boolean;
  errors: Record<number, string>;
  disabled?: boolean;
}) {
  const t = useTranslations('bo.purchases.lines');
  const tc = useTranslations('bo.common');
  const taxRates = lookups?.taxRates ?? [];
  const patch = (key: number, p: Partial<DocLine>) => setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const pickProduct = (l: DocLine, p: Product | null) => {
    if (!p) return patch(l.key, { product: null });
    patch(l.key, {
      product: p,
      description: l.description || p.name,
      unitCost: l.unitCost && Number(l.unitCost) > 0 ? l.unitCost : Number(p.costPrice) > 0 ? p.costPrice.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '',
      taxRateId: p.taxRateId ?? '',
      accountId: '',
    });
  };
  const money = (v: bigint) => formatMoney(scaledToString(v), currency);
  const totals = totalsOf(lines, taxRates);

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold">{t('title')}</legend>
      <ul className="space-y-3">
        {lines.map((l, idx) => {
          const amounts = previewLine(l.quantity, l.unitCost, taxRates.find((x) => x.id === l.taxRateId)?.ratePercent ?? '0');
          const needAccount = withAccount && (!l.product || !l.product.trackInventory);
          return (
            <li key={l.key} className="rounded-xl border border-border p-3">
              <div className="grid gap-2 sm:grid-cols-6">
                <div className="sm:col-span-3">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('product')}</span>
                  <ProductCombobox ariaLabel={`${t('product')} ${idx + 1}`} params={{ purchasable: 'true' }} value={l.product} onChange={(p) => pickProduct(l, p)} />
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor={`dl-desc-${l.key}`} className="mb-1 block text-xs font-medium text-muted-foreground">
                    {tc('fields.description')}
                  </label>
                  <Input id={`dl-desc-${l.key}`} value={l.description} maxLength={300} onChange={(e) => patch(l.key, { description: e.target.value })} aria-invalid={!!errors[l.key] && !l.product && !l.description.trim()} />
                </div>
                <div>
                  <label htmlFor={`dl-qty-${l.key}`} className="mb-1 block text-xs font-medium text-muted-foreground">
                    {tc('fields.quantity')}
                  </label>
                  <Input id={`dl-qty-${l.key}`} inputMode="decimal" className="tabular" value={l.quantity} onChange={(e) => patch(l.key, { quantity: e.target.value })} aria-invalid={!!errors[l.key] && !(AMOUNT.test(l.quantity) && Number(l.quantity) > 0)} />
                </div>
                <div>
                  <label htmlFor={`dl-cost-${l.key}`} className="mb-1 block text-xs font-medium text-muted-foreground">
                    {t('unitCost')}
                  </label>
                  <Input id={`dl-cost-${l.key}`} inputMode="decimal" className="tabular" value={l.unitCost} onChange={(e) => patch(l.key, { unitCost: e.target.value })} aria-invalid={!!errors[l.key] && !AMOUNT.test(l.unitCost)} />
                </div>
                <div className={needAccount ? '' : 'sm:col-span-2'}>
                  <label htmlFor={`dl-tax-${l.key}`} className="mb-1 block text-xs font-medium text-muted-foreground">
                    {tc('fields.tax')}
                  </label>
                  <Select id={`dl-tax-${l.key}`} value={l.taxRateId} onChange={(e) => patch(l.key, { taxRateId: e.target.value })}>
                    <option value="">{t('noTax')}</option>
                    {taxRates.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </div>
                {needAccount ? (
                  <div className="sm:col-span-2">
                    <label htmlFor={`dl-acc-${l.key}`} className="mb-1 block text-xs font-medium text-muted-foreground">
                      {t('account')}
                    </label>
                    <Select id={`dl-acc-${l.key}`} value={l.accountId} onChange={(e) => patch(l.key, { accountId: e.target.value })}>
                      <option value="">{t('defaultAccount')}</option>
                      {(lookups?.expenseAccounts ?? []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} {a.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : null}
                <div className={`flex items-end justify-between gap-2 ${needAccount ? 'sm:col-span-6' : 'sm:col-span-2'}`}>
                  <p className="tabular pb-2 text-sm">
                    <span className="text-xs text-muted-foreground">{t('lineTotal')} </span>
                    <span className="font-semibold">{money(amounts.total)}</span>
                  </p>
                  <Button type="button" variant="ghost" size="sm" className="text-danger" disabled={lines.length === 1} onClick={() => setLines((cur) => cur.filter((x) => x.key !== l.key))} aria-label={`${tc('actions.remove')} ${idx + 1}`}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> {tc('actions.remove')}
                  </Button>
                </div>
              </div>
              {errors[l.key] ? (
                <p role="alert" className="mt-2 text-xs font-medium text-danger">
                  {errors[l.key]}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => setLines((cur) => [...cur, blankLine()])}>
        <Plus className="h-4 w-4" aria-hidden="true" /> {t('addLine')}
      </Button>
      <dl className="ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm" aria-live="polite">
        <dt className="text-muted-foreground">{t('subtotal')}</dt>
        <dd className="tabular text-right">{formatMoney(totals.subtotal, currency)}</dd>
        <dt className="text-muted-foreground">{tc('fields.tax')}</dt>
        <dd className="tabular text-right">{formatMoney(totals.tax, currency)}</dd>
        <dt className="font-semibold">{tc('fields.total')}</dt>
        <dd className="tabular text-right font-display text-base font-extrabold">{formatMoney(totals.total, currency)}</dd>
      </dl>
      <p className="text-xs text-muted-foreground">{t('serverTotals')}</p>
    </fieldset>
  );
}

/** Converts editor lines to the API payload (tax is explicit: '' means no tax, never "product default"). */
export function linesPayload(lines: DocLine[], withAccount: boolean) {
  return lines.map((l) => ({
    productId: l.product?.id ?? null,
    description: l.description.trim() || undefined,
    quantity: l.quantity,
    unitCost: l.unitCost,
    taxRateId: l.taxRateId || null,
    ...(withAccount && l.accountId ? { accountId: l.accountId } : {}),
  }));
}
