'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { previewLine, previewTotals, parseScaled, scaledToString, type PreviewLine } from './money';
import { AsyncPicker, productFetcher, useFmt, useProductsAvailable, type DocLine, type ProductLite, type TaxRateOpt } from './sales-shared';

export interface LineState {
  key: string;
  productId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  taxRateId: string;
  /** The product's default tax: used for the preview when no tax is chosen explicitly (the server applies it too). */
  productTaxRateId: string;
  unit: string;
}

let seq = 0;
export const emptyLine = (taxRateId = ''): LineState => ({ key: `l${++seq}`, productId: '', description: '', quantity: '1', unitPrice: '', discountPercent: '0', taxRateId, productTaxRateId: '', unit: '' });

/** Number as typed by an API decimal string: "3.0000" -> "3", "10.5000" -> "10.5". */
export const trimDecimal = (v: string | number | null | undefined): string => {
  const s = String(v ?? '');
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
};

export function linesFromDoc(lines: Pick<DocLine, 'productId' | 'description' | 'quantity' | 'unitPrice' | 'discountPercent' | 'taxRateId' | 'unit'>[]): LineState[] {
  return lines.map((l) => ({
    key: `l${++seq}`,
    productId: l.productId ?? '',
    description: l.description,
    quantity: trimDecimal(l.quantity),
    unitPrice: trimDecimal(l.unitPrice),
    discountPercent: trimDecimal(l.discountPercent ?? '0') || '0',
    taxRateId: l.taxRateId ?? '',
    productTaxRateId: '',
    unit: l.unit ?? '',
  }));
}

export interface LinePayload {
  productId?: string;
  description: string;
  quantity: string;
  unit?: string;
  unitPrice: string;
  discountPercent: string;
  taxRateId?: string;
}
export function linesToPayload(lines: LineState[], opts: { unit?: boolean } = { unit: true }): LinePayload[] {
  return lines.map((l) => ({
    ...(l.productId ? { productId: l.productId } : {}),
    description: l.description.trim(),
    quantity: l.quantity.trim(),
    ...(opts.unit && l.unit ? { unit: l.unit } : {}),
    unitPrice: l.unitPrice.trim(),
    discountPercent: l.discountPercent.trim() || '0',
    ...(l.taxRateId ? { taxRateId: l.taxRateId } : {}),
  }));
}

/** Per-line client validation. Keys look like `lines.0.unitPrice`. Messages come from the caller's translations. */
export function validateLines(lines: LineState[], msg: { required: string; amount: string; quantity: string; percent: string }): Record<string, string> {
  const errors: Record<string, string> = {};
  lines.forEach((l, i) => {
    if (!l.description.trim()) errors[`lines.${i}.description`] = msg.required;
    const q = parseScaled(l.quantity);
    if (q === null || q <= 0n) errors[`lines.${i}.quantity`] = msg.quantity;
    if (parseScaled(l.unitPrice) === null) errors[`lines.${i}.unitPrice`] = msg.amount;
    const d = parseScaled(l.discountPercent || '0');
    if (d === null || d > 1_000_000n) errors[`lines.${i}.discountPercent`] = msg.percent;
  });
  return errors;
}

export function useLinePreview(lines: LineState[], taxRates: TaxRateOpt[], shipping: string = '0') {
  return useMemo(() => {
    const rate = new Map(taxRates.map((r) => [r.id, r.ratePercent]));
    const per: PreviewLine[] = lines.map((l) => previewLine({ quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent || '0', taxPercent: rate.get(l.taxRateId || l.productTaxRateId) ?? '0' }));
    return { per, totals: previewTotals(per, shipping) };
  }, [lines, taxRates, shipping]);
}

export function LineItemsEditor({
  lines,
  onChange,
  taxRates,
  currency,
  errors = {},
  showDiscount = true,
  shipping,
  disabled,
}: {
  lines: LineState[];
  onChange: (lines: LineState[]) => void;
  taxRates: TaxRateOpt[];
  currency: string;
  errors?: Record<string, string>;
  showDiscount?: boolean;
  /** When given, the shipping amount is edited and totalled here. */
  shipping?: { value: string; onChange: (v: string) => void; error?: string };
  disabled?: boolean;
}) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const fmt = useFmt();
  const productsAvailable = useProductsAvailable();
  const { per, totals } = useLinePreview(lines, taxRates, shipping?.value || '0');
  const set = (i: number, patch: Partial<LineState>) => onChange(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const money = (v: bigint) => fmt.money(scaledToString(v), currency);

  const pick = (i: number, p: ProductLite | null) => {
    if (!p) return set(i, { productId: '', productTaxRateId: '' });
    set(i, {
      productId: p.id,
      description: p.name,
      unitPrice: trimDecimal(p.salePrice ?? lines[i]!.unitPrice),
      taxRateId: p.taxRateId && taxRates.some((r) => r.id === p.taxRateId) ? p.taxRateId : lines[i]!.taxRateId,
      productTaxRateId: p.taxRateId ?? '',
      unit: p.unit ?? '',
    });
  };

  return (
    <div className="space-y-3">
      <ul className="space-y-3" aria-label={t('form.lines')}>
        {lines.map((l, i) => {
          const err = (f: string) => errors[`lines.${i}.${f}`];
          const idp = `line-${l.key}`;
          return (
            <li key={l.key} className="rounded-xl border border-border bg-surface p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('form.lineN', { n: i + 1 })}</span>
                <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-danger" disabled={disabled || lines.length <= 1} onClick={() => onChange(lines.filter((_, idx) => idx !== i))} aria-label={t('form.removeLine', { n: i + 1 })}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-12">
                {productsAvailable ? (
                  <div className="col-span-2 md:col-span-4">
                    <Label htmlFor={`${idp}-product`} className="text-xs">
                      {t('form.product')}
                    </Label>
                    <AsyncPicker<ProductLite>
                      id={`${idp}-product`}
                      value={l.productId ? { id: l.productId, name: l.description } : null}
                      onChange={(p) => pick(i, p)}
                      queryKey="products"
                      fetcher={productFetcher}
                      display={(p) => p.name}
                      renderOption={(p) => (
                        <>
                          {p.name}
                          {p.sku ? <span className="ml-2 text-xs text-muted-foreground">{p.sku}</span> : null}
                        </>
                      )}
                      placeholder={t('form.productPlaceholder')}
                      disabled={disabled}
                      className="[&_input]:h-10"
                    />
                  </div>
                ) : null}
                <div className={productsAvailable ? 'col-span-2 md:col-span-8' : 'col-span-2 md:col-span-12'}>
                  <Label htmlFor={`${idp}-desc`} className="text-xs">
                    {tc('fields.description')} <span className="text-danger" aria-hidden="true">*</span>
                  </Label>
                  <Input id={`${idp}-desc`} className="h-10" value={l.description} maxLength={500} disabled={disabled} aria-invalid={!!err('description')} aria-describedby={err('description') ? `${idp}-desc-err` : undefined} onChange={(e) => set(i, { description: e.target.value })} />
                  {err('description') ? (
                    <p id={`${idp}-desc-err`} role="alert" className="mt-1 text-xs font-medium text-danger">
                      {err('description')}
                    </p>
                  ) : null}
                </div>
                <div className="md:col-span-2">
                  <Label htmlFor={`${idp}-qty`} className="text-xs">
                    {tc('fields.quantity')}
                  </Label>
                  <Input id={`${idp}-qty`} inputMode="decimal" className="h-10 text-right tabular" value={l.quantity} disabled={disabled} aria-invalid={!!err('quantity')} onChange={(e) => set(i, { quantity: e.target.value })} />
                  {err('quantity') ? (
                    <p role="alert" className="mt-1 text-xs font-medium text-danger">
                      {err('quantity')}
                    </p>
                  ) : null}
                </div>
                <div className="md:col-span-3">
                  <Label htmlFor={`${idp}-price`} className="text-xs">
                    {tc('fields.price')}
                  </Label>
                  <Input id={`${idp}-price`} inputMode="decimal" className="h-10 text-right tabular" value={l.unitPrice} disabled={disabled} aria-invalid={!!err('unitPrice')} onChange={(e) => set(i, { unitPrice: e.target.value })} />
                  {err('unitPrice') ? (
                    <p role="alert" className="mt-1 text-xs font-medium text-danger">
                      {err('unitPrice')}
                    </p>
                  ) : null}
                </div>
                {showDiscount ? (
                  <div className="md:col-span-2">
                    <Label htmlFor={`${idp}-disc`} className="text-xs">
                      {t('form.discountPercent')}
                    </Label>
                    <Input id={`${idp}-disc`} inputMode="decimal" className="h-10 text-right tabular" value={l.discountPercent} disabled={disabled} aria-invalid={!!err('discountPercent')} onChange={(e) => set(i, { discountPercent: e.target.value })} />
                    {err('discountPercent') ? (
                      <p role="alert" className="mt-1 text-xs font-medium text-danger">
                        {err('discountPercent')}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className={showDiscount ? 'col-span-2 md:col-span-3' : 'col-span-2 md:col-span-5'}>
                  <Label htmlFor={`${idp}-tax`} className="text-xs">
                    {tc('fields.tax')}
                  </Label>
                  <Select id={`${idp}-tax`} className="h-10" value={l.taxRateId} disabled={disabled} onChange={(e) => set(i, { taxRateId: e.target.value })}>
                    <option value="">{l.productTaxRateId ? t('form.taxProductDefault') : t('form.noTax')}</option>
                    {taxRates.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="col-span-2 flex items-end justify-between gap-2 md:col-span-12">
                  <span className="text-xs text-muted-foreground">{t('form.lineTotal')}</span>
                  <span className="tabular text-sm font-semibold">{money(per[i]?.total ?? 0n)}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onChange([...lines, emptyLine()])}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        {t('form.addLine')}
      </Button>

      <div className="ml-auto w-full max-w-sm space-y-1.5 rounded-xl border border-border bg-surface-sunken p-4 text-sm" aria-live="polite" aria-label={t('form.totals')}>
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t('form.subtotal')}</span>
          <span className="tabular">{money(totals.subtotal)}</span>
        </div>
        {showDiscount ? (
          <div className="flex justify-between">
            <span className="text-muted-foreground">{tc('fields.discount')}</span>
            <span className="tabular">-{money(totals.discount)}</span>
          </div>
        ) : null}
        <div className="flex justify-between">
          <span className="text-muted-foreground">{tc('fields.tax')}</span>
          <span className="tabular">{money(totals.tax)}</span>
        </div>
        {shipping ? (
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="shipping-amount" className="mb-0 font-normal text-muted-foreground">
              {t('form.shipping')}
            </Label>
            <div className="w-32">
              <Input id="shipping-amount" inputMode="decimal" className="h-9 text-right tabular" value={shipping.value} disabled={disabled} aria-invalid={!!shipping.error} onChange={(e) => shipping.onChange(e.target.value)} />
            </div>
          </div>
        ) : null}
        {shipping?.error ? (
          <p role="alert" className="text-right text-xs font-medium text-danger">
            {shipping.error}
          </p>
        ) : null}
        <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
          <span>{tc('fields.total')}</span>
          <span className="tabular">{money(totals.total)}</span>
        </div>
        <p className="text-xs text-muted-foreground">{t('form.previewNote')}</p>
      </div>
    </div>
  );
}
