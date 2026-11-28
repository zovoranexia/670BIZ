'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormSheet, useApiMutation, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';

interface ImportResult {
  dryRun: boolean;
  totalRows: number;
  validRows: number;
  toCreate: number;
  toUpdate: number;
  created: number;
  updated: number;
  categoriesToCreate: string[];
  errors: { row: number; sku: string; errors: string[] }[];
  committed: boolean;
}

const MAX_CHARS = 95_000;
const TEMPLATE = 'sku,name,type,barcode,category,unit,salePrice,costPrice,taxRate,trackInventory,reorderLevel,reorderQuantity,sellable,purchasable,active,description\nSKU-001,Sample product,PRODUCT,,General,pcs,10.00,6.50,,true,5,20,true,true,true,\n';

/** CSV import: paste or choose a file, validate (dry run) and see row errors, then commit. */
export function ProductImportSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.inventory.import');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const [csv, setCsv] = useState('');
  const [updateExisting, setUpdateExisting] = useState(false);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setCsv('');
      setResult(null);
      setError(null);
      setUpdateExisting(false);
      setSkipInvalid(false);
    }
  }, [open]);

  const run = useApiMutation<boolean, ImportResult>({
    resource: ['products', 'stock'],
    silentError: true,
    mutationFn: (dryRun) => api<ImportResult>('/inventory/products/import', { method: 'POST', body: { csv, dryRun, updateExisting, skipInvalid } }),
  });
  const submit = (dryRun: boolean) => {
    setError(null);
    run.mutate(dryRun, {
      onSuccess: (r) => setResult(r),
      onError: (e) => {
        if (e instanceof ApiError && e.code === 'IMPORT_HAS_ERRORS' && e.details) setResult(e.details as ImportResult);
        else setError(e instanceof ApiError && e.status === 400 && e.message ? e.message : message(e));
      },
    });
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    setCsv(text);
    setResult(null);
  };
  const tooBig = csv.length > MAX_CHARS;
  const canCommit = !!result && result.dryRun && result.validRows > 0 && (result.errors.length === 0 || skipInvalid);
  const checkbox = 'h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]';

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t('title')}
      description={t('description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {result?.committed ? tc('actions.close') : tc('actions.cancel')}
          </Button>
          {!result?.committed ? (
            <>
              <Button variant="outline" disabled={!csv.trim() || tooBig || run.isPending} onClick={() => submit(true)}>
                {t('validate')}
              </Button>
              <Button disabled={!canCommit || run.isPending} onClick={() => submit(false)}>
                {t('commit', { count: result?.validRows ?? 0 })}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="space-y-4">
        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <input ref={file} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} aria-label={t('chooseFile')} />
          <Button variant="outline" size="sm" onClick={() => file.current?.click()}>
            {t('chooseFile')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
              const a = document.createElement('a');
              a.href = url;
              a.download = 'products-template.csv';
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            {t('downloadTemplate')}
          </Button>
        </div>
        <div>
          <label htmlFor="imp-csv" className="mb-1.5 block text-sm font-medium">
            {t('csvLabel')}
          </label>
          <Textarea
            id="imp-csv"
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setResult(null);
            }}
            rows={8}
            spellCheck={false}
            className="font-mono text-xs"
            aria-invalid={tooBig}
          />
          <p className={`mt-1 text-xs ${tooBig ? 'text-danger' : 'text-muted-foreground'}`}>{tooBig ? t('tooLarge', { max: MAX_CHARS.toLocaleString() }) : t('hint')}</p>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" className={checkbox} checked={updateExisting} onChange={(e) => (setUpdateExisting(e.target.checked), setResult(null))} /> {t('updateExisting')}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" className={checkbox} checked={skipInvalid} onChange={(e) => setSkipInvalid(e.target.checked)} /> {t('skipInvalid')}
          </label>
        </div>

        <div aria-live="polite">
          {result ? (
            <section className="space-y-3 rounded-xl border border-border bg-surface-sunken p-4 text-sm">
              <h3 className="font-semibold">{result.committed ? t('doneTitle') : t('summaryTitle')}</h3>
              {result.committed ? (
                <p>{t('done', { created: result.created, updated: result.updated })}</p>
              ) : (
                <ul className="space-y-0.5">
                  <li>{t('rows', { total: result.totalRows })}</li>
                  <li>{t('valid', { count: result.validRows })}</li>
                  <li>{t('willCreate', { count: result.toCreate })}</li>
                  <li>{t('willUpdate', { count: result.toUpdate })}</li>
                  {result.categoriesToCreate.length ? <li>{t('newCategories', { names: result.categoriesToCreate.join(', ') })}</li> : null}
                </ul>
              )}
              {result.errors.length ? (
                <div>
                  <h4 className="font-semibold text-danger">{t('errorsTitle', { count: result.errors.length })}</h4>
                  <ul className="mt-1 max-h-60 space-y-1 overflow-auto text-xs">
                    {result.errors.map((e) => (
                      <li key={`${e.row}-${e.sku}`}>
                        <span className="font-semibold">{t('rowLabel', { row: e.row })}</span> {e.sku ? `(${e.sku}) ` : ''}
                        {e.errors.join('; ')}
                      </li>
                    ))}
                  </ul>
                  {!skipInvalid && !result.committed ? <p className="mt-2 text-xs text-muted-foreground">{t('allOrNothing')}</p> : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </FormSheet>
  );
}
