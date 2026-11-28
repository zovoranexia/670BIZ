'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { DataTable, FormSheet, StatusBadge, useApiMutation, useList, useListState, type Column } from '@/components/bo';
import { CodeBlock, DetailRow, FormError, Mono, prettyJson, SwitchRow, useFormErrors, useNotifyError } from './settings2-ui';

export interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  isActive: boolean;
  failureCount: number;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export type DeliveryStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'EXHAUSTED';
export interface Delivery {
  id: string;
  endpointId: string;
  eventId: string;
  event: string;
  payload: unknown;
  status: DeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  responseBody: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  endpoint?: { id: string; url: string };
}

export const WEBHOOK_EVENTS = [
  'invoice.issued', 'invoice.paid', 'invoice.voided', 'payment.recorded', 'quote.accepted', 'contact.created', 'lead.converted',
  'ticket.created', 'ticket.resolved', 'license.issued', 'license.revoked', 'hosting.status_changed',
] as const;

export const endpointState = (e: Pick<Endpoint, 'isActive' | 'disabledAt'>): 'active' | 'inactive' | 'autoDisabled' => (e.disabledAt ? 'autoDisabled' : e.isActive ? 'active' : 'inactive');

/** Human label for an event type (`invoice.paid` -> "Invoice paid"); unknown events show their raw key. */
export function useEventLabel() {
  const t = useTranslations('bo.settings.webhooks');
  return (event: string): string => {
    if (event === '*') return t('allEvents');
    const key = `eventNames.${event.replace(/\./g, '_')}` as 'eventNames.ping';
    return t.has(key) ? t(key) : event;
  };
}

const isUrl = (v: string) => {
  try {
    return /^https?:$/.test(new URL(v).protocol);
  } catch {
    return false;
  }
};

const schema = (m: (k: 'urlRequired' | 'urlInvalid' | 'eventsRequired') => string) =>
  z
    .object({
      url: z.string().trim().min(1, m('urlRequired')).max(2000).refine(isUrl, m('urlInvalid')),
      description: z.string().trim().max(300),
      isActive: z.boolean(),
      allEvents: z.boolean(),
      events: z.array(z.string()),
    })
    .refine((v) => v.allEvents || v.events.length > 0, { path: ['events'], message: m('eventsRequired') });
type FormValues = z.infer<ReturnType<typeof schema>>;

/** Create / edit sheet. On create, `onSecret` receives the signing secret exactly once (it is not kept in the mutation result). */
export function EndpointFormSheet({ open, onOpenChange, endpoint, onSecret, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; endpoint?: Endpoint | null; onSecret?: (secret: string) => void; onSaved?: () => void }) {
  const t = useTranslations('bo.settings.webhooks');
  const tc = useTranslations('bo.common');
  const label = useEventLabel();
  const baseId = useId();
  const [formError, setFormError] = useState<string | null>(null);
  const codes = { WEBHOOK_LIMIT: t('codes.WEBHOOK_LIMIT'), ENDPOINT_INACTIVE: t('codes.ENDPOINT_INACTIVE') };
  const form = useForm<FormValues>({
    resolver: zodResolver(schema((k) => t(`errors.${k}`))),
    defaultValues: { url: '', description: '', isActive: true, allEvents: false, events: [] },
  });
  const applyError = useFormErrors(form, codes);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    form.reset(
      endpoint
        ? { url: endpoint.url, description: endpoint.description ?? '', isActive: endpoint.isActive && !endpoint.disabledAt, allEvents: endpoint.events.includes('*'), events: endpoint.events.filter((e) => e !== '*') }
        : { url: '', description: '', isActive: true, allEvents: false, events: [] },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, endpoint?.id]);

  const save = useApiMutation<FormValues, { id: string }>({
    resource: 'webhooks',
    silentError: true,
    successMessage: endpoint ? tc('toast.saved') : t('toast.created'),
    mutationFn: async (v) => {
      const body = { url: v.url, description: v.description || null, isActive: v.isActive, events: v.allEvents ? ['*'] : v.events };
      if (endpoint) {
        await api(`/webhooks/${endpoint.id}`, { method: 'PATCH', body });
        return { id: endpoint.id };
      }
      const res = await api<Endpoint & { secret: string }>('/webhooks', { method: 'POST', body });
      onSecret?.(res.secret);
      return { id: res.id };
    },
    onSuccess: () => {
      onOpenChange(false);
      onSaved?.();
    },
  });

  const allEvents = form.watch('allEvents');
  const events = form.watch('events');

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => !save.isPending && onOpenChange(o)}
      title={endpoint ? t('form.editTitle') : t('form.createTitle')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="webhook-form" disabled={save.isPending}>
            {t('form.submit')}
          </Button>
        </>
      }
    >
      <form
        id="webhook-form"
        noValidate
        className="space-y-5"
        onSubmit={form.handleSubmit((v) => {
          setFormError(null);
          save.mutate(v, { onError: (e) => setFormError(applyError(e)) });
        })}
      >
        <FormError message={formError} />
        <Field id={`${baseId}-url`} label={t('form.url')} hint={t('form.urlHint')} required error={form.formState.errors.url?.message}>
          {(aria) => <Input {...aria} type="url" inputMode="url" autoComplete="off" placeholder="https://example.com/webhooks/670biz" {...form.register('url')} />}
        </Field>
        <Field id={`${baseId}-desc`} label={t('form.description')} error={form.formState.errors.description?.message}>
          {(aria) => <Input {...aria} maxLength={300} autoComplete="off" placeholder={t('form.descriptionPlaceholder')} {...form.register('description')} />}
        </Field>
        <Controller control={form.control} name="isActive" render={({ field }) => <SwitchRow id={`${baseId}-active`} label={t('form.active')} checked={field.value} onCheckedChange={field.onChange} />} />

        <fieldset aria-describedby={`${baseId}-events-hint`}>
          <legend className="mb-1 text-sm font-medium">
            {t('form.events')}
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          </legend>
          <p id={`${baseId}-events-hint`} className="mb-2 text-xs text-muted-foreground">
            {t('form.eventsHint')}
          </p>
          <div className={`rounded-lg border p-3 ${form.formState.errors.events ? 'border-danger' : 'border-border'}`}>
            <label htmlFor={`${baseId}-all`} className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input id={`${baseId}-all`} type="checkbox" checked={allEvents} onChange={(e) => form.setValue('allEvents', e.target.checked, { shouldValidate: form.formState.isSubmitted })} className="mt-0.5 h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" />
              <span>
                <span className="font-semibold">{t('form.allEventsOption')}</span> <Mono>*</Mono>
                <span className="block text-xs text-muted-foreground">{t('form.allEventsHint')}</span>
              </span>
            </label>
            <ul className="mt-3 grid gap-x-4 gap-y-2 border-t border-border pt-3 sm:grid-cols-2">
              {WEBHOOK_EVENTS.map((ev) => {
                const id = `${baseId}-ev-${ev}`;
                const checked = allEvents || events.includes(ev);
                return (
                  <li key={ev}>
                    <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm">
                      <input
                        id={id}
                        type="checkbox"
                        checked={checked}
                        disabled={allEvents}
                        onChange={(e) => form.setValue('events', e.target.checked ? [...events, ev] : events.filter((x) => x !== ev), { shouldValidate: form.formState.isSubmitted })}
                        className="mt-0.5 h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]"
                      />
                      <span>
                        {label(ev)}
                        <Mono className="ml-1.5">{ev}</Mono>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
          {form.formState.errors.events ? (
            <p role="alert" className="mt-1.5 text-xs font-medium text-danger">
              {form.formState.errors.events.message}
            </p>
          ) : null}
        </fieldset>
      </form>
    </FormSheet>
  );
}

const STATUS_TONE = { PENDING: 'warning', SUCCESS: 'success', FAILED: 'danger', EXHAUSTED: 'danger' } as const;
const STATUSES: DeliveryStatus[] = ['PENDING', 'SUCCESS', 'FAILED', 'EXHAUSTED'];

/** Delivery log for every endpoint, or for one endpoint when `endpointId` is set. */
export function DeliveriesTable({ endpointId, canManage }: { endpointId?: string; canManage: boolean }) {
  const t = useTranslations('bo.settings.webhooks');
  const tf = useTranslations('bo.common.fields');
  const locale = useLocale();
  const label = useEventLabel();
  const ls = useListState({ status: '' }, 25);
  const list = useList<Delivery>('webhooks', endpointId ? `/webhooks/${endpointId}/deliveries` : '/webhooks/deliveries', ls.params);
  const [selected, setSelected] = useState<Delivery | null>(null);
  const notify = useNotifyError({ DELIVERY_NOT_RETRYABLE: t('codes.DELIVERY_NOT_RETRYABLE'), ENDPOINT_INACTIVE: t('codes.ENDPOINT_INACTIVE') });
  const retry = useApiMutation<string>({ resource: 'webhooks', silentError: true, mutationFn: (id) => api(`/webhooks/deliveries/${id}/retry`, { method: 'POST' }), successMessage: t('toast.retried') });
  const statusLabel = (s: DeliveryStatus) => t(`deliveries.status.${s}`);

  const columns: Column<Delivery>[] = [
    {
      key: 'event',
      header: t('deliveries.columns.event'),
      cell: (d) => (
        <button type="button" onClick={() => setSelected(d)} className="text-left font-semibold hover:text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {label(d.event)}
          <Mono className="mt-0.5 block w-fit">{d.event}</Mono>
        </button>
      ),
    },
    ...(endpointId ? [] : [{ key: 'endpoint', header: t('deliveries.columns.endpoint'), cell: (d: Delivery) => <span className="block max-w-[16rem] truncate text-muted-foreground">{d.endpoint?.url}</span>, hideBelow: 'md' as const }]),
    { key: 'status', header: t('deliveries.columns.status'), cell: (d) => <StatusBadge status={d.status} tone={STATUS_TONE[d.status]} label={statusLabel(d.status)} /> },
    { key: 'attempts', header: t('deliveries.columns.attempts'), cell: (d) => <span className="tabular">{d.attempts}</span>, align: 'right', hideBelow: 'sm' },
    { key: 'response', header: t('deliveries.columns.response'), cell: (d) => (d.responseStatus ? <Mono>{d.responseStatus}</Mono> : <span className="text-muted-foreground">-</span>), hideBelow: 'md' },
    { key: 'time', header: t('deliveries.columns.time'), cell: (d) => <span className="whitespace-nowrap">{formatDateTime(d.createdAt, locale)}</span>, hideBelow: 'sm' },
    {
      key: 'actions',
      header: t('deliveries.columns.actions'),
      align: 'right',
      cell: (d) =>
        canManage && (d.status === 'FAILED' || d.status === 'EXHAUSTED') ? (
          <Button type="button" variant="outline" size="sm" disabled={retry.isPending} onClick={() => retry.mutate(d.id, { onError: notify })}>
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            {t('deliveries.retry')}
          </Button>
        ) : null,
    },
  ];

  return (
    <>
      <DataTable
        caption={t('deliveries.caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(d) => d.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        emptyTitle={t('deliveries.emptyTitle')}
        emptyBody={t('deliveries.emptyBody')}
        toolbar={
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('deliveries.filterStatus')}</span>
            <Select value={String(ls.filters.status ?? '')} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{tf('all')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
          </label>
        }
      />
      <FormSheet open={selected !== null} onOpenChange={(o) => !o && setSelected(null)} title={t('deliveries.sheetTitle')} width="lg">
        {selected ? (
          <div className="space-y-4">
            <dl>
              <DetailRow label={t('deliveries.columns.event')}>
                {label(selected.event)} <Mono>{selected.event}</Mono>
              </DetailRow>
              <DetailRow label={t('deliveries.columns.status')}>
                <StatusBadge status={selected.status} tone={STATUS_TONE[selected.status]} label={statusLabel(selected.status)} />
              </DetailRow>
              <DetailRow label={t('deliveries.eventId')}>
                <Mono>{selected.eventId}</Mono>
              </DetailRow>
              <DetailRow label={t('deliveries.columns.attempts')}>{selected.attempts}</DetailRow>
              <DetailRow label={t('deliveries.responseStatus')}>{selected.responseStatus ?? t('deliveries.noResponse')}</DetailRow>
              <DetailRow label={t('deliveries.nextAttempt')}>{selected.nextAttemptAt ? formatDateTime(selected.nextAttemptAt, locale) : t('deliveries.empty')}</DetailRow>
              <DetailRow label={t('deliveries.deliveredAt')}>{selected.deliveredAt ? formatDateTime(selected.deliveredAt, locale) : t('deliveries.empty')}</DetailRow>
              <DetailRow label={t('deliveries.columns.time')}>{formatDateTime(selected.createdAt, locale)}</DetailRow>
            </dl>
            <div>
              <h3 className="mb-1.5 text-sm font-semibold">{t('deliveries.responseBody')}</h3>
              <CodeBlock label={t('deliveries.responseBody')}>{selected.responseBody || t('deliveries.noResponse')}</CodeBlock>
            </div>
            <div>
              <h3 className="mb-1.5 text-sm font-semibold">{t('deliveries.payload')}</h3>
              <CodeBlock label={t('deliveries.payload')}>{prettyJson(selected.payload)}</CodeBlock>
            </div>
          </div>
        ) : null}
      </FormSheet>
    </>
  );
}
