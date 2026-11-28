'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Pencil } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { DataTable, FormSheet, useApiMutation, useCan, useResource, type Column } from '@/components/bo';
import { asPaged, FormError, humanize, Mono, useFormErrors } from './settings2-ui';

type ResetPeriod = 'NEVER' | 'YEARLY' | 'MONTHLY';
interface Sequence {
  key: string;
  prefix: string;
  suffix: string;
  padding: number;
  nextNumber: number;
  resetPeriod: ResetPeriod;
  started: boolean;
  example: string;
}

const example = (prefix: string, next: number, padding: number, suffix: string) => `${prefix}${String(Number.isFinite(next) ? next : 1).padStart(Number.isFinite(padding) ? Math.min(Math.max(padding, 1), 12) : 5, '0')}${suffix}`;

const schema = (m: (k: 'paddingInvalid' | 'nextInvalid') => string, current: number) =>
  z.object({
    prefix: z.string().trim().max(20),
    suffix: z.string().trim().max(20),
    padding: z.string().regex(/^\d{1,2}$/, m('paddingInvalid')).refine((v) => Number(v) >= 1 && Number(v) <= 12, m('paddingInvalid')),
    resetPeriod: z.enum(['NEVER', 'YEARLY', 'MONTHLY']),
    nextNumber: z.string().regex(/^\d{1,10}$/, m('nextInvalid')).refine((v) => Number(v) >= current && Number(v) <= 2_000_000_000, m('nextInvalid')),
  });
type FormValues = z.infer<ReturnType<typeof schema>>;

function useDocumentName() {
  const t = useTranslations('bo.settings.taxes.numbering');
  return (key: string) => (t.has(`documents.${key}` as 'documents.INVOICE') ? t(`documents.${key}` as 'documents.INVOICE') : humanize(key));
}

function NumberingSheet({ seq, onClose }: { seq: Sequence | null; onClose: () => void }) {
  const t = useTranslations('bo.settings.taxes');
  const tc = useTranslations('bo.common');
  const docName = useDocumentName();
  const baseId = useId();
  const [formError, setFormError] = useState<string | null>(null);
  const [kept, setKept] = useState<Sequence | null>(null);
  const shown = seq ?? kept;
  const form = useForm<FormValues>({
    resolver: zodResolver(schema((k) => t(`errors.${k === 'paddingInvalid' ? 'paddingInvalid' : 'nextInvalid'}`), shown?.nextNumber ?? 1)),
    defaultValues: { prefix: '', suffix: '', padding: '5', resetPeriod: 'NEVER', nextNumber: '1' },
  });
  const applyError = useFormErrors(form, { NUMBER_ALREADY_ISSUED: t('codes.NUMBER_ALREADY_ISSUED') });

  useEffect(() => {
    if (!seq) return;
    setKept(seq);
    setFormError(null);
    form.reset({ prefix: seq.prefix, suffix: seq.suffix, padding: String(seq.padding), resetPeriod: seq.resetPeriod, nextNumber: String(seq.nextNumber) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq?.key]);

  const save = useApiMutation<FormValues>({
    resource: 'numbering',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (v) => {
      if (!shown) return Promise.resolve(null);
      // Only changed fields are sent: an untouched next number must never be re-sent (it could race a document being issued).
      const body: Record<string, unknown> = {};
      if (v.prefix.trim() !== shown.prefix) body.prefix = v.prefix.trim();
      if (v.suffix.trim() !== shown.suffix) body.suffix = v.suffix.trim();
      if (Number(v.padding) !== shown.padding) body.padding = Number(v.padding);
      if (v.resetPeriod !== shown.resetPeriod) body.resetPeriod = v.resetPeriod;
      if (Number(v.nextNumber) !== shown.nextNumber) body.nextNumber = Number(v.nextNumber);
      return api(`/numbering/${shown.key}`, { method: 'PATCH', body });
    },
    onSuccess: onClose,
  });

  const [prefix, suffix, padding, next] = form.watch(['prefix', 'suffix', 'padding', 'nextNumber']);
  const errors = form.formState.errors;

  return (
    <FormSheet
      open={seq !== null}
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={t('numbering.form.title', { document: shown ? docName(shown.key) : '' })}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="numbering-form" disabled={save.isPending}>
            {t('numbering.form.submit')}
          </Button>
        </>
      }
    >
      <form
        id="numbering-form"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit((v) => {
          setFormError(null);
          save.mutate(v, { onError: (e) => setFormError(applyError(e)) });
        })}
      >
        <FormError message={formError} />
        <div className="rounded-lg border border-border bg-surface-sunken p-3" aria-live="polite">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('numbering.form.example')}</p>
          <p className="mt-1 font-mono text-lg font-bold">{example(prefix ?? '', Number(next), Number(padding), suffix ?? '')}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${baseId}-prefix`} label={t('numbering.form.prefix')} error={errors.prefix?.message}>
            {(aria) => <Input {...aria} maxLength={20} autoComplete="off" {...form.register('prefix')} />}
          </Field>
          <Field id={`${baseId}-suffix`} label={t('numbering.form.suffix')} error={errors.suffix?.message}>
            {(aria) => <Input {...aria} maxLength={20} autoComplete="off" {...form.register('suffix')} />}
          </Field>
          <Field id={`${baseId}-padding`} label={t('numbering.form.padding')} hint={t('numbering.form.paddingHint')} error={errors.padding?.message}>
            {(aria) => <Input {...aria} inputMode="numeric" autoComplete="off" className="tabular" {...form.register('padding')} />}
          </Field>
          <Field id={`${baseId}-reset`} label={t('numbering.form.reset')} error={errors.resetPeriod?.message}>
            {(aria) => (
              <Select {...aria} {...form.register('resetPeriod')}>
                {(['NEVER', 'YEARLY', 'MONTHLY'] as ResetPeriod[]).map((r) => (
                  <option key={r} value={r}>
                    {t(`numbering.reset.${r}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field id={`${baseId}-next`} label={t('numbering.form.next')} hint={t('numbering.form.nextHint')} error={errors.nextNumber?.message}>
          {(aria) => <Input {...aria} inputMode="numeric" autoComplete="off" className="tabular" {...form.register('nextNumber')} />}
        </Field>
      </form>
    </FormSheet>
  );
}

export function NumberingTab() {
  const t = useTranslations('bo.settings.taxes');
  const docName = useDocumentName();
  const canManage = useCan('setting:update');
  const q = useResource<Sequence[]>('numbering', '/numbering');
  const [editing, setEditing] = useState<Sequence | null>(null);

  const columns: Column<Sequence>[] = [
    {
      key: 'document',
      header: t('numbering.columns.document'),
      cell: (s) => (
        <div>
          <span className="font-semibold">{docName(s.key)}</span>
          {!s.started ? <Badge tone="neutral" className="ml-2">{t('numbering.notStarted')}</Badge> : null}
        </div>
      ),
    },
    { key: 'example', header: t('numbering.columns.example'), cell: (s) => <Mono>{s.example}</Mono> },
    { key: 'prefix', header: t('numbering.columns.prefix'), cell: (s) => (s.prefix ? <Mono>{s.prefix}</Mono> : <span className="text-muted-foreground">-</span>), hideBelow: 'md' },
    { key: 'suffix', header: t('numbering.columns.suffix'), cell: (s) => (s.suffix ? <Mono>{s.suffix}</Mono> : <span className="text-muted-foreground">-</span>), hideBelow: 'lg' },
    { key: 'padding', header: t('numbering.columns.padding'), cell: (s) => <span className="tabular">{s.padding}</span>, align: 'right', hideBelow: 'lg' },
    { key: 'next', header: t('numbering.columns.next'), cell: (s) => <span className="tabular">{s.nextNumber}</span>, align: 'right', hideBelow: 'sm' },
    { key: 'reset', header: t('numbering.columns.reset'), cell: (s) => t(`numbering.reset.${s.resetPeriod}`), hideBelow: 'md' },
    {
      key: 'actions',
      header: t('numbering.columns.actions'),
      align: 'right',
      cell: (s) =>
        canManage ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(s)} aria-label={`${t('numbering.edit')}: ${docName(s.key)}`}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{t('numbering.edit')}</span>
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">{t('numbering.intro')}</p>
      <DataTable caption={t('numbering.caption')} columns={columns} data={asPaged(q.data)} loading={q.isLoading} fetching={q.isFetching} error={q.error} onRetry={() => void q.refetch()} rowKey={(s) => s.key} onPage={() => undefined} />
      <NumberingSheet seq={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
