'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';
import { emptyToNull, fieldErrors, useInventoryLookups, type Product } from './inventory-shared';

const LOCALES = ['pt', 'tet', 'id'] as const;
const AMOUNT = /^\d+(\.\d{1,4})?$/;

export function ProductFormSheet({ open, onOpenChange, product, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; product?: Product | null; onSaved?: (p: Product) => void }) {
  const t = useTranslations('bo.inventory');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!product;
  const lookups = useInventoryLookups(open);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const amount = z.string().trim().refine((v) => v === '' || AMOUNT.test(v), tc('errors.invalidAmount'));
    const requiredAmount = z.string().trim().min(1, tc('errors.required')).refine((v) => AMOUNT.test(v), tc('errors.invalidAmount'));
    return z.object({
      type: z.enum(['PRODUCT', 'SERVICE']),
      sku: z.string().trim().min(1, tc('errors.required')).max(64),
      barcode: z.string().trim().max(64),
      name: z.string().trim().min(1, tc('errors.required')).max(200),
      description: z.string().trim().max(4000),
      categoryId: z.string(),
      unit: z.string().trim().min(1, tc('errors.required')).max(20),
      salePrice: requiredAmount,
      costPrice: requiredAmount,
      taxRateId: z.string(),
      trackInventory: z.boolean(),
      reorderLevel: amount,
      reorderQuantity: amount,
      incomeAccountId: z.string(),
      expenseAccountId: z.string(),
      inventoryAccountId: z.string(),
      isSellable: z.boolean(),
      isPurchasable: z.boolean(),
      isActive: z.boolean(),
      imageUrl: z.string().trim().max(500).refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), t('products.form.imageUrlInvalid')),
      pt_name: z.string().trim().max(200),
      pt_description: z.string().trim().max(4000),
      tet_name: z.string().trim().max(200),
      tet_description: z.string().trim().max(4000),
      id_name: z.string().trim().max(200),
      id_description: z.string().trim().max(4000),
    });
  }, [tc, t]);
  type Values = z.infer<typeof schema>;

  const toValues = (p?: Product | null): Values => ({
    type: p?.type ?? 'PRODUCT',
    sku: p?.sku ?? '',
    barcode: p?.barcode ?? '',
    name: p?.name ?? '',
    description: p?.description ?? '',
    categoryId: p?.categoryId ?? '',
    unit: p?.unit ?? 'pcs',
    salePrice: p ? p.salePrice : '0',
    costPrice: p ? p.costPrice : '0',
    taxRateId: p?.taxRateId ?? '',
    trackInventory: p?.trackInventory ?? true,
    reorderLevel: p?.reorderLevel ?? '',
    reorderQuantity: p?.reorderQuantity ?? '',
    incomeAccountId: p?.incomeAccountId ?? '',
    expenseAccountId: p?.expenseAccountId ?? '',
    inventoryAccountId: p?.inventoryAccountId ?? '',
    isSellable: p?.isSellable ?? true,
    isPurchasable: p?.isPurchasable ?? true,
    isActive: p?.isActive ?? true,
    imageUrl: p?.imageUrl ?? '',
    pt_name: p?.translations?.pt?.name ?? '',
    pt_description: p?.translations?.pt?.description ?? '',
    tet_name: p?.translations?.tet?.name ?? '',
    tet_description: p?.translations?.tet?.description ?? '',
    id_name: p?.translations?.id?.name ?? '',
    id_description: p?.translations?.id?.description ?? '',
  });

  const { register, handleSubmit, reset, watch, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(product) });
  useEffect(() => {
    if (open) {
      reset(toValues(product));
      setServerError(null);
    }
  }, [open, product?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const type = watch('type');
  const tracked = watch('trackInventory');
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  const save = useApiMutation<Record<string, unknown>, Product>({
    resource: ['products', 'stock'],
    silentError: true,
    successMessage: editing ? t('products.toast.updated') : t('products.toast.created'),
    mutationFn: (b) => (editing ? api<Product>(`/inventory/products/${product!.id}`, { method: 'PATCH', body: b }) : api<Product>('/inventory/products', { method: 'POST', body: b })),
    onSuccess: (p) => {
      onOpenChange(false);
      onSaved?.(p);
    },
  });

  const submit = handleSubmit((v) => {
    setServerError(null);
    const translations: Record<string, { name?: string; description?: string }> = {};
    for (const l of LOCALES) {
      const name = v[`${l}_name` as keyof Values] as string;
      const description = v[`${l}_description` as keyof Values] as string;
      if (name || description) translations[l] = { ...(name ? { name } : {}), ...(description ? { description } : {}) };
    }
    const isService = v.type === 'SERVICE';
    const body: Record<string, unknown> = {
      type: v.type, sku: v.sku, barcode: emptyToNull(v.barcode), name: v.name, description: emptyToNull(v.description), categoryId: emptyToNull(v.categoryId), unit: v.unit,
      salePrice: v.salePrice, costPrice: v.costPrice, taxRateId: emptyToNull(v.taxRateId), trackInventory: isService ? false : v.trackInventory,
      reorderLevel: isService || !v.trackInventory ? null : emptyToNull(v.reorderLevel), reorderQuantity: isService || !v.trackInventory ? null : emptyToNull(v.reorderQuantity),
      incomeAccountId: emptyToNull(v.incomeAccountId), expenseAccountId: emptyToNull(v.expenseAccountId), inventoryAccountId: isService ? null : emptyToNull(v.inventoryAccountId),
      isSellable: v.isSellable, isPurchasable: v.isPurchasable, isActive: v.isActive, imageUrl: emptyToNull(v.imageUrl), translations: Object.keys(translations).length ? translations : null,
    };
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        let handled = false;
        for (const [path, m] of Object.entries(fe)) {
          if (path in v) {
            setError(path as keyof Values, { message: m });
            handled = true;
          }
        }
        if (e instanceof ApiError && e.code === 'DUPLICATE_SKU') {
          setError('sku', { message: e.message });
          handled = true;
        } else if (e instanceof ApiError && e.code === 'DUPLICATE_BARCODE') {
          setError('barcode', { message: e.message });
          handled = true;
        }
        if (!handled) setServerError(errorMessage(e));
      },
    });
  });

  const l = lookups.data;
  const checkbox = 'h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]';
  const accountOptions = (types: string[]) => (l?.accounts ?? []).filter((a) => types.includes(a.type));

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={editing ? t('products.form.editTitle') : t('products.form.createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="product-form" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="product-form" onSubmit={submit} noValidate className="space-y-6">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}

        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">{t('products.form.general')}</legend>
          <Field id="pf-type" label={t('products.form.type')}>
            {(a) => (
              <Select {...a} {...register('type')}>
                <option value="PRODUCT">{t('products.type.PRODUCT')}</option>
                <option value="SERVICE">{t('products.type.SERVICE')}</option>
              </Select>
            )}
          </Field>
          <Field id="pf-sku" label={t('products.form.sku')} required error={err('sku')}>
            {(a) => <Input {...a} {...register('sku')} />}
          </Field>
          <Field id="pf-name" label={t('products.form.name')} required error={err('name')} className="sm:col-span-2">
            {(a) => <Input {...a} {...register('name')} />}
          </Field>
          <Field id="pf-desc" label={t('products.form.description')} error={err('description')} className="sm:col-span-2">
            {(a) => <Textarea {...a} {...register('description')} rows={3} />}
          </Field>
          <Field id="pf-barcode" label={t('products.form.barcode')} error={err('barcode')}>
            {(a) => <Input {...a} {...register('barcode')} />}
          </Field>
          <Field id="pf-unit" label={t('products.form.unit')} required error={err('unit')}>
            {(a) => <Input {...a} {...register('unit')} />}
          </Field>
          <Field id="pf-cat" label={t('products.form.category')}>
            {(a) => (
              <Select {...a} {...register('categoryId')}>
                <option value="">{t('products.form.noCategory')}</option>
                {(l?.categories ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="pf-img" label={t('products.form.imageUrl')} hint={t('products.form.imageUrlHint')} error={err('imageUrl')}>
            {(a) => <Input {...a} {...register('imageUrl')} inputMode="url" placeholder="https://" />}
          </Field>
        </fieldset>

        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-2 text-sm font-semibold">{t('products.form.pricing')}</legend>
          <Field id="pf-sale" label={t('products.form.salePrice')} required error={err('salePrice')}>
            {(a) => <Input {...a} {...register('salePrice')} inputMode="decimal" className="tabular" />}
          </Field>
          <Field id="pf-cost" label={t('products.form.costPrice')} required error={err('costPrice')}>
            {(a) => <Input {...a} {...register('costPrice')} inputMode="decimal" className="tabular" />}
          </Field>
          <Field id="pf-tax" label={t('products.form.taxRate')}>
            {(a) => (
              <Select {...a} {...register('taxRateId')}>
                <option value="">{t('products.form.noTax')}</option>
                {(l?.taxRates ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">{t('products.form.availability')}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkbox} {...register('isSellable')} /> {t('products.form.sellable')}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkbox} {...register('isPurchasable')} /> {t('products.form.purchasable')}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkbox} {...register('isActive')} /> {t('products.form.active')}
            </label>
          </div>
        </fieldset>

        {type === 'PRODUCT' ? (
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold">{t('products.form.stock')}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className={`${checkbox} mt-0.5`} {...register('trackInventory')} />
              <span>
                {t('products.form.trackInventory')}
                <span className="block text-xs text-muted-foreground">{t('products.form.trackInventoryHint')}</span>
              </span>
            </label>
            {tracked ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="pf-rl" label={t('products.form.reorderLevel')} hint={t('products.form.reorderLevelHint')} error={err('reorderLevel')}>
                  {(a) => <Input {...a} {...register('reorderLevel')} inputMode="decimal" className="tabular" />}
                </Field>
                <Field id="pf-rq" label={t('products.form.reorderQuantity')} error={err('reorderQuantity')}>
                  {(a) => <Input {...a} {...register('reorderQuantity')} inputMode="decimal" className="tabular" />}
                </Field>
              </div>
            ) : null}
          </fieldset>
        ) : null}

        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-2 text-sm font-semibold">{t('products.form.accounting')}</legend>
          <Field id="pf-inc" label={t('products.form.incomeAccount')}>
            {(a) => (
              <Select {...a} {...register('incomeAccountId')}>
                <option value="">{t('products.form.defaultAccount')}</option>
                {accountOptions(['REVENUE']).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.code} {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="pf-exp" label={t('products.form.expenseAccount')}>
            {(a) => (
              <Select {...a} {...register('expenseAccountId')}>
                <option value="">{t('products.form.defaultAccount')}</option>
                {accountOptions(['EXPENSE', 'ASSET']).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.code} {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {type === 'PRODUCT' ? (
            <Field id="pf-inv" label={t('products.form.inventoryAccount')}>
              {(a) => (
                <Select {...a} {...register('inventoryAccountId')}>
                  <option value="">{t('products.form.defaultAccount')}</option>
                  {accountOptions(['ASSET']).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} {x.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">{t('products.form.translations')}</legend>
          <p className="text-xs text-muted-foreground">{t('products.form.translationsHint')}</p>
          {LOCALES.map((loc) => (
            <div key={loc} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:col-span-2">{t(`locales.${loc}`)}</p>
              <Field id={`pf-${loc}-name`} label={t('products.form.translatedName')}>
                {(a) => <Input {...a} {...register(`${loc}_name` as keyof Values)} lang={loc === 'tet' ? 'tet' : loc} />}
              </Field>
              <Field id={`pf-${loc}-desc`} label={t('products.form.translatedDescription')}>
                {(a) => <Input {...a} {...register(`${loc}_description` as keyof Values)} lang={loc === 'tet' ? 'tet' : loc} />}
              </Field>
            </div>
          ))}
        </fieldset>
      </form>
    </FormSheet>
  );
}
