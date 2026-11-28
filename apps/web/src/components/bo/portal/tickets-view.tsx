'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { DataTable, FormSheet, useApiMutation, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { ApiError, api } from '@/lib/http';
import { PRIORITY_VALUES, PortalHeading, TICKET_STATUS_VALUES, TicketStatusBadge, useFormatters, usePriorityLabel } from './portal-ui';
import { Notice } from './portal-ui';
import { PORTAL, usePortalPath, type PortalMe, type TicketRow } from './portal-api';

interface TicketForm {
  subject: string;
  message: string;
  priority: (typeof PRIORITY_VALUES)[number];
  contactId: string;
}

function NewTicketSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.portal.tickets');
  const path = usePortalPath();
  const router = useRouter();
  const priorityLabel = usePriorityLabel();
  const me = useResource<PortalMe>(PORTAL, '/portal/me');
  const contacts = me.data?.contacts ?? [];
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        subject: z.string().trim().min(3, t('form.subjectMin')).max(200),
        message: z.string().trim().min(3, t('form.messageMin')).max(10_000),
        priority: z.enum(PRIORITY_VALUES),
        contactId: z.string(),
      }),
    [t],
  );
  const form = useForm<TicketForm>({ resolver: zodResolver(schema), defaultValues: { subject: '', message: '', priority: 'MEDIUM', contactId: '' } });
  const { register, handleSubmit, reset, getValues, setValue, formState } = form;

  useEffect(() => {
    if (open) {
      reset({ subject: '', message: '', priority: 'MEDIUM', contactId: '' });
      setServerError(null);
    }
  }, [open, reset]);

  // With several linked customer profiles the select must really hold the profile it shows (it would otherwise render blank).
  const firstContact = contacts[0]?.id;
  useEffect(() => {
    if (open && firstContact && !getValues('contactId')) setValue('contactId', firstContact);
  }, [open, firstContact, getValues, setValue]);

  const create = useApiMutation<TicketForm, TicketRow>({
    resource: PORTAL,
    silentError: true,
    mutationFn: (v) => api<TicketRow>('/portal/tickets', { method: 'POST', body: { subject: v.subject, message: v.message, priority: v.priority, ...(v.contactId || contacts[0]?.id ? { contactId: v.contactId || contacts[0]?.id } : {}) } }),
    successMessage: (r) => t('form.created', { number: r.number }),
    onSuccess: (r) => {
      onOpenChange(false);
      router.push(path(`/tickets/${r.id}`));
    },
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('newTitle')}
      description={t('newDescription')}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('form.cancel')}
          </Button>
          <Button type="submit" form="portal-ticket-form" disabled={create.isPending}>
            {create.isPending ? t('form.submitting') : t('form.submit')}
          </Button>
        </>
      }
    >
      <form
        id="portal-ticket-form"
        noValidate
        className="space-y-4"
        onSubmit={handleSubmit((v) => {
          setServerError(null);
          create.mutate(v, { onError: (e) => setServerError(e instanceof ApiError ? e.message : t('form.failed')) });
        })}
      >
        {contacts.length > 1 ? (
          <Field id="pt-contact" label={t('form.contact')}>
            {(aria) => (
              <Select {...aria} {...register('contactId')}>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field id="pt-subject" label={t('form.subject')} error={formState.errors.subject?.message} required>
          {(aria) => <Input {...aria} maxLength={200} placeholder={t('form.subjectPlaceholder')} {...register('subject')} />}
        </Field>
        <Field id="pt-priority" label={t('form.priority')}>
          {(aria) => (
            <Select {...aria} {...register('priority')}>
              {PRIORITY_VALUES.map((p) => (
                <option key={p} value={p}>
                  {priorityLabel(p)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="pt-message" label={t('form.message')} error={formState.errors.message?.message} required>
          {(aria) => <Textarea {...aria} rows={7} maxLength={10_000} placeholder={t('form.messagePlaceholder')} {...register('message')} />}
        </Field>
        <div aria-live="polite">{serverError ? <Notice tone="danger">{serverError}</Notice> : null}</div>
      </form>
    </FormSheet>
  );
}

export function PortalTicketsView() {
  const t = useTranslations('bo.portal.tickets');
  const ts = useTranslations('bo.portal.ticketStatus');
  const path = usePortalPath();
  const f = useFormatters();
  const priorityLabel = usePriorityLabel();
  const ls = useListState({ status: '' });
  const list = useList<TicketRow>(PORTAL, '/portal/tickets', ls.params);
  const [open, setOpen] = useState(false);

  // The dashboard links here with ?new=1 to start a request straight away.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('new') === '1') setOpen(true);
  }, []);

  const columns: Column<TicketRow>[] = [
    {
      key: 'number',
      header: t('number'),
      cell: (r) => (
        <Link href={path(`/tickets/${r.id}`)} className="font-semibold text-brand-primary underline-offset-4 hover:underline" onClick={(e) => e.stopPropagation()}>
          {r.number}
        </Link>
      ),
    },
    { key: 'subject', header: t('subject'), className: 'max-w-[18rem] truncate', cell: (r) => r.subject },
    { key: 'priority', header: t('priority'), hideBelow: 'md', cell: (r) => priorityLabel(r.priority) },
    { key: 'status', header: t('status'), cell: (r) => <TicketStatusBadge status={r.status} /> },
    { key: 'updated', header: t('updated'), hideBelow: 'sm', cell: (r) => f.dateTime(r.lastActivityAt) },
  ];

  return (
    <>
      <PortalHeading
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('new')}
          </Button>
        }
      />
      <DataTable
        caption={t('caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => path(`/tickets/${r.id}`)}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
        emptyAction={
          <Button size="sm" onClick={() => setOpen(true)}>
            {t('new')}
          </Button>
        }
        toolbar={
          <Select aria-label={t('filter')} value={String(ls.filters.status ?? '')} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem]">
            <option value="">{t('filterAll')}</option>
            {TICKET_STATUS_VALUES.map((s) => (
              <option key={s} value={s}>
                {ts(s)}
              </option>
            ))}
          </Select>
        }
      />
      <NewTicketSheet open={open} onOpenChange={setOpen} />
    </>
  );
}
