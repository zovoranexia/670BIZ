'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Lock, Plus } from 'lucide-react';
import { z } from 'zod';
import { EmptyState, ErrorState, FormSheet, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useResource, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { api } from '@/lib/http';
import { fieldErrors, orgToday, ServerError, useAccountingError, useDate } from './lib';

interface Period {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'CLOSED' | 'LOCKED';
  closedAt: string | null;
}

export function FiscalPeriodsPanel() {
  const t = useTranslations('bo.accounting.periods');
  const tc = useTranslations('bo.common');
  const fmt = useDate();
  const confirm = useConfirm();
  const toast = useToast();
  const message = useAccountingError();
  const can = useCan('fiscal_period:close');
  const q = useResource<Period[]>('accounting-periods', '/accounting/fiscal-periods');
  const [creating, setCreating] = useState(false);

  const close = useApiMutation<Period>({
    resource: 'accounting-periods',
    silentError: true,
    successMessage: t('toast.closed'),
    mutationFn: (p) => api(`/accounting/fiscal-periods/${p.id}/close`, { method: 'POST' }),
  });

  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        {can ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('new')}
          </Button>
        ) : null}
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : (q.data ?? []).length === 0 ? (
        <EmptyState title={t('empty')}>{t('emptyBody')}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[34rem] border-collapse text-sm">
            <caption className="sr-only">{t('title')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.name')}</th>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.from')}</th>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.to')}</th>
                <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.status')}</th>
                <th scope="col" className="px-3 py-2.5 text-right">{tc('actions.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(q.data ?? []).map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2 font-semibold">{p.name}</td>
                  <td className="tabular px-3 py-2">{fmt(p.startDate)}</td>
                  <td className="tabular px-3 py-2">{fmt(p.endDate)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={p.status === 'OPEN' ? 'OPEN' : 'CLOSED'} label={t(`status.${p.status}`)} />
                    {p.closedAt ? <span className="ml-2 text-xs text-muted-foreground">{fmt(p.closedAt)}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {can && p.status === 'OPEN' ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          if (!(await confirm({ danger: true, title: t('closeTitle', { name: p.name }), body: t('closeBody'), confirmLabel: t('close') }))) return;
                          close.mutate(p, { onError: (e) => toast.error(message(e)) });
                        }}
                      >
                        <Lock className="h-4 w-4" aria-hidden="true" />
                        {t('close')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PeriodSheet open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function PeriodSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.accounting.periods');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z
        .object({
          name: z.string().trim().min(1, tc('errors.required')).max(60),
          startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
          endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tc('errors.invalidDate')),
        })
        .refine((v) => v.endDate >= v.startDate, { message: t('errors.order'), path: ['endDate'] }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const blank = (): Values => {
    const today = orgToday();
    return { name: today.slice(0, 7), startDate: `${today.slice(0, 7)}-01`, endDate: today };
  };
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank() });
  useEffect(() => {
    if (open) {
      reset(blank());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const mutation = useApiMutation<Values>({
    resource: 'accounting-periods',
    silentError: true,
    successMessage: tc('toast.created'),
    mutationFn: (body) => api('/accounting/fiscal-periods', { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(v, {
      onError: (e) => {
        let handled = false;
        for (const [path, m] of Object.entries(fieldErrors(e))) if (path in v) (setError(path as keyof Values, { message: m }), (handled = true));
        if (!handled) setServerError(message(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="period-form" disabled={mutation.isPending}>
            {tc('actions.create')}
          </Button>
        </>
      }
    >
      <form id="period-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        <Field id="fp-name" label={tc('fields.name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="fp-start" label={tc('fields.from')} required error={err('startDate')}>
            {(a) => <Input {...a} type="date" {...register('startDate')} />}
          </Field>
          <Field id="fp-end" label={tc('fields.to')} required error={err('endDate')}>
            {(a) => <Input {...a} type="date" {...register('endDate')} />}
          </Field>
        </div>
      </form>
    </FormSheet>
  );
}
