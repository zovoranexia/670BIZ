'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileUp } from 'lucide-react';
import { FormSheet, useErrorMessage, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/http';
import { downloadText, parseCsv } from './crm-shared';

const CHUNK = 100;
const MAX_ROWS = 5000;
const KEYS = ['type', 'name', 'firstName', 'lastName', 'company', 'jobTitle', 'email', 'phone', 'mobile', 'website', 'taxId', 'code', 'status', 'group', 'paymentTermsDays', 'creditLimit', 'currencyCode', 'tags', 'source', 'marketingOptOut'] as const;
type Key = (typeof KEYS)[number];

const ALIASES: Record<string, Key> = {
  type: 'type', name: 'name', fullname: 'name', companyname: 'name', displayname: 'name',
  firstname: 'firstName', lastname: 'lastName', surname: 'lastName',
  company: 'company', parentcompany: 'company', organization: 'company', organisation: 'company',
  jobtitle: 'jobTitle', title: 'jobTitle', position: 'jobTitle',
  email: 'email', emailaddress: 'email', phone: 'phone', telephone: 'phone', mobile: 'mobile', cell: 'mobile',
  website: 'website', url: 'website', taxid: 'taxId', vat: 'taxId', vatnumber: 'taxId', tin: 'taxId',
  code: 'code', customernumber: 'code', customercode: 'code', status: 'status',
  group: 'group', customergroup: 'group', paymentterms: 'paymentTermsDays', paymenttermsdays: 'paymentTermsDays',
  creditlimit: 'creditLimit', currency: 'currencyCode', currencycode: 'currencyCode',
  tags: 'tags', source: 'source', marketingoptout: 'marketingOptOut', optout: 'marketingOptOut',
};

interface RowIssue {
  row: number;
  field: string;
  message: string;
}
interface Summary {
  total: number;
  valid: number;
  created: number;
  skipped: { row: number; reason: 'DUPLICATE_EMAIL' | 'DUPLICATE_CODE'; value: string }[];
  errors: RowIssue[];
}
type ChunkResult = Summary & { dryRun: boolean };

const TEMPLATE = `${KEYS.join(',')}\r\nCOMPANY,Acme Trading Lda,,,,,info@acme.example,+670 7700 0000,,https://acme.example,,C-1001,ACTIVE,,30,5000,USD,vip;wholesale,Referral,false\r\n`;

export function ContactImportSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.crm.import');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const message = useErrorMessage();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<Partial<Record<Key, string>>[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState<'validate' | 'import' | null>(null);
  const [progress, setProgress] = useState(0);

  const reset = () => {
    setFileName('');
    setRows([]);
    setIgnored([]);
    setFileError(null);
    setSummary(null);
    setDone(false);
    setBusy(null);
    setProgress(0);
    if (fileRef.current) fileRef.current.value = '';
  };
  const close = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };

  const onFile = async (file: File | undefined) => {
    reset();
    if (!file) return;
    setFileName(file.name);
    if (file.size > 5_000_000) return setFileError(t('errors.tooLarge'));
    const grid = parseCsv(await file.text());
    if (grid.length < 2) return setFileError(t('errors.empty'));
    const header = grid[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const map = header.map((h) => ALIASES[h]);
    setIgnored(grid[0]!.filter((_, i) => !map[i]).map((h) => h.trim()).filter(Boolean));
    if (!map.some((m) => m === 'name' || m === 'firstName' || m === 'lastName')) return setFileError(t('errors.noNameColumn'));
    const body = grid.slice(1);
    if (body.length > MAX_ROWS) return setFileError(t('errors.tooManyRows', { max: MAX_ROWS }));
    setRows(
      body.map((r) => {
        const o: Partial<Record<Key, string>> = {};
        map.forEach((k, i) => {
          if (k && r[i] !== undefined && r[i]!.trim() !== '') o[k] = r[i]!.trim();
        });
        return o;
      }),
    );
  };

  const run = async (dryRun: boolean): Promise<Summary> => {
    const acc: Summary = { total: 0, valid: 0, created: 0, skipped: [], errors: [] };
    setBusy(dryRun ? 'validate' : 'import');
    setProgress(0);
    for (let i = 0; i < rows.length; i += CHUNK) {
      const res = await api<ChunkResult>('/crm/contacts/import', { method: 'POST', body: { rows: rows.slice(i, i + CHUNK), dryRun } });
      acc.total += res.total;
      acc.valid += res.valid;
      acc.created += res.created;
      acc.skipped.push(...res.skipped.map((s) => ({ ...s, row: s.row + i })));
      acc.errors.push(...res.errors.map((e) => ({ ...e, row: e.row + i })));
      setProgress(Math.min(rows.length, i + CHUNK));
    }
    return acc;
  };

  const validate = async () => {
    try {
      setSummary(await run(true));
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(null);
    }
  };
  const doImport = async () => {
    try {
      const res = await run(false);
      setSummary(res);
      setDone(true);
      await qc.invalidateQueries({ queryKey: ['bo', 'contacts'] });
      toast.success(t('imported', { count: res.created }));
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(null);
    }
  };

  const shownErrors = summary?.errors.slice(0, 50) ?? [];

  return (
    <FormSheet
      open={open}
      onOpenChange={close}
      width="lg"
      title={t('title')}
      description={t('subtitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => close(false)}>
            {done ? tc('actions.close') : tc('actions.cancel')}
          </Button>
          {!done ? (
            <>
              <Button variant="outline" disabled={!rows.length || busy !== null} onClick={() => void validate()}>
                {busy === 'validate' ? t('validating', { done: progress, total: rows.length }) : t('validate')}
              </Button>
              <Button disabled={!summary || summary.valid === 0 || busy !== null} onClick={() => void doImport()}>
                {busy === 'import' ? t('importing', { done: progress, total: rows.length }) : t('import', { count: summary?.valid ?? 0 })}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="space-y-5">
        <section aria-labelledby="imp-step1" className="space-y-2">
          <h3 id="imp-step1" className="text-sm font-semibold">
            {t('step1')}
          </h3>
          <p className="text-sm text-muted-foreground">{t('columnsHint')}</p>
          <code className="block overflow-x-auto rounded-lg bg-surface-sunken px-3 py-2 text-xs">{KEYS.join(', ')}</code>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => downloadText('contacts-template.csv', TEMPLATE)}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('downloadTemplate')}
            </Button>
            <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 text-sm font-semibold hover:bg-surface-sunken focus-within:ring-2 focus-within:ring-ring">
              <FileUp className="h-4 w-4" aria-hidden="true" />
              {t('chooseFile')}
              <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
            {fileName ? <span className="text-sm text-muted-foreground">{fileName}</span> : null}
          </div>
          {fileError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {fileError}
            </p>
          ) : null}
          {rows.length ? (
            <p role="status" className="text-sm">
              {t('rowsRead', { count: rows.length })}
              {ignored.length ? <span className="text-muted-foreground"> {t('ignoredColumns', { columns: ignored.join(', ') })}</span> : null}
            </p>
          ) : null}
        </section>

        {summary ? (
          <section aria-labelledby="imp-step2" aria-live="polite" className="space-y-3">
            <h3 id="imp-step2" className="text-sm font-semibold">
              {done ? t('result') : t('step2')}
            </h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                [t('stats.total'), summary.total],
                [done ? t('stats.created') : t('stats.valid'), done ? summary.created : summary.valid],
                [t('stats.skipped'), summary.skipped.length],
                [t('stats.errors'), summary.errors.length],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="tabular text-xl font-bold">{value}</dd>
                </div>
              ))}
            </dl>
            {summary.skipped.length ? (
              <details className="rounded-lg border border-border p-3 text-sm">
                <summary className="cursor-pointer font-semibold">{t('skippedTitle', { count: summary.skipped.length })}</summary>
                <ul className="mt-2 space-y-1 text-muted-foreground">
                  {summary.skipped.slice(0, 50).map((s, i) => (
                    <li key={i}>{t('skippedRow', { row: s.row + 1, reason: t(`reasons.${s.reason}`), value: s.value })}</li>
                  ))}
                </ul>
              </details>
            ) : null}
            {summary.errors.length ? (
              <div className="overflow-x-auto rounded-lg border border-danger/30">
                <table className="w-full text-sm">
                  <caption className="bg-danger-soft px-3 py-2 text-left font-semibold text-danger">{t('errorsTitle', { count: summary.errors.length })}</caption>
                  <thead className="text-xs uppercase text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-1.5 text-left">{t('table.row')}</th>
                      <th scope="col" className="px-3 py-1.5 text-left">{t('table.field')}</th>
                      <th scope="col" className="px-3 py-1.5 text-left">{t('table.problem')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {shownErrors.map((e, i) => (
                      <tr key={i}>
                        <td className="tabular px-3 py-1.5">{e.row + 1}</td>
                        <td className="px-3 py-1.5 font-mono text-xs">{e.field}</td>
                        <td className="px-3 py-1.5">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {summary.errors.length > shownErrors.length ? <p className="px-3 py-2 text-xs text-muted-foreground">{t('moreErrors', { count: summary.errors.length - shownErrors.length })}</p> : null}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </FormSheet>
  );
}
