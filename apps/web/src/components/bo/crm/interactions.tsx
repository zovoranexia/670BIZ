'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CalendarClock, Mail, MessageCircle, MessageSquare, NotebookPen, Phone, Plus, Users, MapPin } from 'lucide-react';
import { EmptyState, ErrorState, FormSheet, Skeleton, useApiMutation, useCan, useErrorMessage, useList } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { fieldErrors, INTERACTION_TYPES, nz, type Interaction } from './crm-shared';

const ICONS = { CALL: Phone, EMAIL: Mail, MEETING: Users, SMS: MessageSquare, WHATSAPP: MessageCircle, VISIT: MapPin, NOTE: NotebookPen } as const;
const FORM_ID = 'interaction-form';

/** `datetime-local` value for "now" in the browser's local time. */
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function InteractionTimeline({ target }: { target: { contactId: string } | { leadId: string } }) {
  const t = useTranslations('bo.crm.interactions');
  const locale = useLocale();
  const canCreate = useCan('interaction:create');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState('');
  const key = 'contactId' in target ? target.contactId : target.leadId;
  useEffect(() => setPage(1), [key, type]);
  const list = useList<Interaction>('crm-interactions', '/crm/interactions', { ...target, page, pageSize: 10, type });

  return (
    <section aria-label={t('title')} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select aria-label={t('filterType')} value={type} onChange={(e) => setType(e.target.value)} className="h-9 w-auto min-w-36">
          <option value="">{t('allTypes')}</option>
          {INTERACTION_TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`types.${x}`)}
            </option>
          ))}
        </Select>
        {canCreate ? (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('log')}
          </Button>
        ) : null}
      </div>

      {list.error && !list.data ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : null}
      {list.isLoading ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : null}
      {list.data && list.data.items.length === 0 ? (
        <EmptyState title={t('empty')}>{canCreate ? t('emptyBody') : null}</EmptyState>
      ) : null}
      {list.data?.items.length ? (
        <ol className="space-y-3">
          {list.data.items.map((i) => {
            const Icon = ICONS[i.type];
            return (
              <li key={i.id} className="flex gap-3 rounded-xl border border-border bg-surface p-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-brand-primary">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="font-semibold">
                      <span className="sr-only">{t(`types.${i.type}`)}: </span>
                      {i.subject || t(`types.${i.type}`)}
                    </p>
                    <time dateTime={i.occurredAt} className="text-xs text-muted-foreground">
                      {formatDateTime(i.occurredAt, locale)}
                    </time>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t(`types.${i.type}`)}
                    {i.durationMinutes ? ` · ${t('minutes', { count: i.durationMinutes })}` : ''}
                    {i.outcome ? ` · ${i.outcome}` : ''}
                  </p>
                  {i.body ? <p className="mt-1.5 whitespace-pre-wrap text-sm">{i.body}</p> : null}
                  {i.followUpAt ? (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-warning">
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('followUp', { date: formatDateTime(i.followUpAt, locale) })}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      {list.data && list.data.meta.totalPages > 1 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t('newer')}
          </Button>
          <span className="tabular">{t('pageOf', { page: list.data.meta.page, pages: list.data.meta.totalPages })}</span>
          <Button variant="outline" size="sm" disabled={page >= list.data.meta.totalPages} onClick={() => setPage(page + 1)}>
            {t('older')}
          </Button>
        </div>
      ) : null}

      <InteractionForm open={open} onOpenChange={setOpen} target={target} />
    </section>
  );
}

function InteractionForm({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: { contactId: string } | { leadId: string } }) {
  const t = useTranslations('bo.crm.interactions');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        type: z.enum(INTERACTION_TYPES),
        subject: z.string().trim().max(200),
        body: z.string().trim().max(10000),
        occurredAt: z.string().min(1, tc('errors.required')),
        durationMinutes: z.string().trim().refine((v) => !v || (/^\d{1,4}$/.test(v) && Number(v) <= 1440), tc('errors.invalidNumber')),
        outcome: z.string().trim().max(200),
        followUpAt: z.string(),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const empty = (): Values => ({ type: 'CALL', subject: '', body: '', occurredAt: nowLocal(), durationMinutes: '', outcome: '', followUpAt: '' });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: empty() });
  useEffect(() => {
    if (open) {
      reset(empty());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['crm-interactions', 'contacts', 'leads'],
    silentError: true,
    successMessage: t('logged'),
    mutationFn: (body) => api('/crm/interactions', { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });

  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      {
        ...target,
        type: v.type,
        subject: nz(v.subject) ?? undefined,
        body: nz(v.body) ?? undefined,
        occurredAt: new Date(v.occurredAt).toISOString(),
        durationMinutes: v.durationMinutes ? Number(v.durationMinutes) : undefined,
        outcome: nz(v.outcome) ?? undefined,
        followUpAt: v.followUpAt ? new Date(v.followUpAt).toISOString() : undefined,
      },
      {
        onError: (e) => {
          const fe = fieldErrors(e);
          let handled = false;
          for (const [path, message] of Object.entries(fe)) {
            if (path in v) {
              setError(path as keyof Values, { message });
              handled = true;
            }
          }
          if (!handled) setServerError(errorMessage(e));
        },
      },
    );
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('logTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-3">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="ix-type" label={t('fields.type')}>
          {(a) => (
            <Select {...a} {...register('type')}>
              {INTERACTION_TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`types.${x}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ix-subject" label={t('fields.subject')} error={err('subject')}>
          {(a) => <Input {...a} {...register('subject')} />}
        </Field>
        <Field id="ix-body" label={t('fields.notes')} error={err('body')}>
          {(a) => <Textarea {...a} rows={5} {...register('body')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ix-when" label={t('fields.occurredAt')} required error={err('occurredAt')}>
            {(a) => <Input {...a} type="datetime-local" {...register('occurredAt')} />}
          </Field>
          <Field id="ix-duration" label={t('fields.duration')} error={err('durationMinutes')}>
            {(a) => <Input {...a} inputMode="numeric" {...register('durationMinutes')} />}
          </Field>
          <Field id="ix-outcome" label={t('fields.outcome')} error={err('outcome')}>
            {(a) => <Input {...a} {...register('outcome')} />}
          </Field>
          <Field id="ix-followup" label={t('fields.followUpAt')} error={err('followUpAt')}>
            {(a) => <Input {...a} type="datetime-local" {...register('followUpAt')} />}
          </Field>
        </div>
      </form>
    </FormSheet>
  );
}
