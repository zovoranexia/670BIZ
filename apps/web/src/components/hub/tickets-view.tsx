'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { hubApi, type NewTicket } from '@/lib/hub-api';
import { ticketSchema, type TicketValues } from '@/lib/schemas';
import { formatDate } from '@/lib/format';
import { EmptyState, PageHeader, QueryError, Skeleton, StatusBadge } from './hub-ui';

export function TicketsView() {
  const t = useTranslations('hub.tickets');
  const tc = useTranslations('common');
  const te = useTranslations('hub.errors');
  const locale = useLocale();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['hub', 'tickets'], queryFn: hubApi.tickets });
  // Records a ticket can be linked to (both lists are shared with the other hub pages via the query cache).
  const licenses = useQuery({ queryKey: ['hub', 'licenses'], queryFn: hubApi.licenses, enabled: open });
  const hosting = useQuery({ queryKey: ['hub', 'hosting'], queryFn: hubApi.hosting, enabled: open });

  const form = useForm<TicketValues>({
    resolver: zodResolver(ticketSchema((k) => t(`errors.${k as 'subject'}`))),
    defaultValues: { subject: '', related: '', priority: 'MEDIUM', message: '' },
  });
  const create = useMutation({
    mutationFn: (v: TicketValues) => {
      const [kind, id] = v.related.split(':');
      const body: NewTicket = { subject: v.subject, message: v.message, priority: v.priority };
      if (kind === 'license' && id) body.licenseId = id;
      if (kind === 'hosting' && id) body.hostingSubscriptionId = id;
      return hubApi.createTicket(body);
    },
    onSuccess: (tk) => {
      setCreated(tk.number);
      setOpen(false);
      form.reset();
      void qc.invalidateQueries({ queryKey: ['hub', 'tickets'] });
    },
  });

  const relatedOptions = [
    ...(licenses.data ?? []).map((l) => ({ value: `license:${l.id}`, label: `${t('relatedLicense')} ${l.key}` })),
    ...(hosting.data ?? []).map((s) => ({ value: `hosting:${s.id}`, label: `${t('relatedHosting')} ${s.number}` })),
  ];
  const tone = { LOW: 'neutral', MEDIUM: 'info', HIGH: 'warning', URGENT: 'danger' } as const;

  return (
    <>
      <PageHeader title={t('title')} actions={<Button onClick={() => { create.reset(); setOpen((o) => !o); }} aria-expanded={open}><Plus className="h-4 w-4" aria-hidden="true" />{t('newTicket')}</Button>} />

      {created ? <p role="status" className="mb-6 rounded-lg bg-success-soft px-4 py-3 text-sm font-medium text-success">{t('created', { number: created })}</p> : null}

      {open ? (
        <Card className="mb-8">
          <CardContent className="p-6">
            <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))} className="grid gap-5 sm:grid-cols-2">
              <Field id="t-subject" label={t('subject')} required error={form.formState.errors.subject?.message} className="sm:col-span-2">
                {(a) => <Input {...a} {...form.register('subject')} />}
              </Field>
              <Field id="t-related" label={t('relatedTo')}>
                {(a) => (
                  <Select {...a} {...form.register('related')}>
                    <option value="">{t('relatedNone')}</option>
                    {relatedOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                )}
              </Field>
              <Field id="t-priority" label={t('priority')}>
                {(a) => <Select {...a} {...form.register('priority')}>{(['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const).map((k) => <option key={k} value={k}>{t(`priorities.${k}`)}</option>)}</Select>}
              </Field>
              <Field id="t-message" label={t('message')} required error={form.formState.errors.message?.message} className="sm:col-span-2">
                {(a) => <Textarea {...a} {...form.register('message')} />}
              </Field>
              {create.isError ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger sm:col-span-2">{te('generic')}</p> : null}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
                <Button type="submit" disabled={create.isPending}>{create.isPending ? '...' : t('create')}</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Skeleton className="h-48" /> : !q.data?.length ? <EmptyState>{t('empty')}</EmptyState> : (
        <ul className="space-y-3">
          {q.data.map((tk) => (
            <li key={tk.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm">
              <div className="min-w-0">
                <p className="font-semibold">{tk.subject}</p>
                <p className="mt-0.5 text-xs text-muted-foreground"><span className="font-mono">{tk.number}</span> · {t('updated')} {formatDate(tk.lastActivityAt, locale)}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={tone[tk.priority]}>{t(`priorities.${tk.priority}`)}</Badge>
                <StatusBadge status={tk.status} label={t(`statuses.${tk.status}`)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
