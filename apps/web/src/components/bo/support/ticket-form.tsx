'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormSheet, useApiMutation, useCan, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { useRouter } from '@/i18n/navigation';
import { ContactPicker, fieldErrors, PRIORITIES, SOURCES, useLookups, usePriorityLabel } from './support-shared';

const FORM_ID = 'ticket-create-form';

/** Create a ticket on behalf of a customer (phone call, e-mail, walk-in). */
export function TicketFormSheet({ open, onOpenChange, defaultContact }: { open: boolean; onOpenChange: (open: boolean) => void; defaultContact?: { id: string; name: string; email: string | null } | null }) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const priorityLabel = usePriorityLabel();
  const errorMessage = useErrorMessage();
  const router = useRouter();
  const canAssign = useCan('ticket:assign');
  const { departments, agents } = useLookups(open);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    return z
      .object({
        contactId: z.string(),
        requesterName: z.string().trim().max(160),
        requesterEmail: z.string().trim().max(200).refine((v) => !v || z.string().email().safeParse(v).success, t('form.errors.email')),
        subject: z.string().trim().min(3, t('form.errors.subjectShort')).max(200),
        message: z.string().trim().min(1, req).max(20_000),
        priority: z.enum(PRIORITIES),
        source: z.enum(SOURCES),
        departmentId: z.string(),
        assigneeId: z.string(),
        autoAssign: z.boolean(),
        tags: z.string().max(600),
      })
      .refine((v) => v.contactId || v.requesterEmail, { message: t('form.errors.requester'), path: ['contactId'] });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const initial = (): Values => ({ contactId: defaultContact?.id ?? '', requesterName: '', requesterEmail: '', subject: '', message: '', priority: 'MEDIUM', source: 'INTERNAL', departmentId: '', assigneeId: '', autoAssign: false, tags: '' });
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { register, handleSubmit, reset, watch, setValue, setError, control, formState } = form;
  const { errors } = formState;
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const contactId = watch('contactId');
  const departmentId = watch('departmentId');
  const assigneeId = watch('assigneeId');
  const autoAssign = watch('autoAssign');

  const mutation = useApiMutation<Values, { id: string }>({
    resource: ['tickets'],
    silentError: true,
    successMessage: tc('toast.created'),
    mutationFn: (v) =>
      api<{ id: string }>('/support/tickets', {
        method: 'POST',
        body: {
          subject: v.subject,
          message: v.message,
          priority: v.priority,
          source: v.source,
          ...(v.contactId ? { contactId: v.contactId } : {}),
          ...(v.requesterName ? { requesterName: v.requesterName } : {}),
          ...(v.requesterEmail ? { requesterEmail: v.requesterEmail } : {}),
          ...(v.departmentId ? { departmentId: v.departmentId } : {}),
          ...(canAssign && v.assigneeId ? { assigneeId: v.assigneeId } : {}),
          ...(canAssign && !v.assigneeId && v.autoAssign && v.departmentId ? { autoAssign: true } : {}),
          tags: v.tags.split(',').map((x) => x.trim()).filter(Boolean),
        },
      }),
    onSuccess: (res) => {
      onOpenChange(false);
      router.push(`/app/support/tickets/${res.id}`);
    },
  });

  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(v, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const keys = Object.keys(fe);
        if (keys.length) keys.forEach((k) => setError(k as keyof Values, { message: fe[k] }));
        else setServerError(errorMessage(e));
      },
    });
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('form.createTitle')}
      description={t('form.createDescription')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={mutation.isPending}>
            {tc('actions.create')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
            {serverError}
          </p>
        ) : null}

        <Field id="tk-contact" label={t('form.customer')} error={errors.contactId?.message} hint={t('form.customerHint')}>
          {(aria) => (
            <Controller
              control={control}
              name="contactId"
              render={({ field }) => (
                <ContactPicker
                  {...aria}
                  value={field.value || null}
                  selected={defaultContact && field.value === defaultContact.id ? defaultContact : null}
                  placeholder={t('form.customerSearch')}
                  clearLabel={t('form.clearCustomer')}
                  onChange={(c) => {
                    field.onChange(c?.id ?? '');
                    if (c) {
                      setValue('requesterName', '');
                      setValue('requesterEmail', '');
                    }
                  }}
                />
              )}
            />
          )}
        </Field>

        {!contactId ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="tk-rname" label={t('form.requesterName')} error={errors.requesterName?.message}>
              {(aria) => <Input {...aria} autoComplete="off" {...register('requesterName')} />}
            </Field>
            <Field id="tk-remail" label={t('form.requesterEmail')} error={errors.requesterEmail?.message}>
              {(aria) => <Input {...aria} type="email" autoComplete="off" {...register('requesterEmail')} />}
            </Field>
          </div>
        ) : null}

        <Field id="tk-subject" label={t('form.subject')} required error={errors.subject?.message}>
          {(aria) => <Input {...aria} maxLength={200} {...register('subject')} />}
        </Field>
        <Field id="tk-message" label={t('form.message')} required error={errors.message?.message} hint={t('form.messageHint')}>
          {(aria) => <Textarea {...aria} rows={6} {...register('message')} />}
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="tk-priority" label={t('fields.priority')}>
            {(aria) => (
              <Select {...aria} {...register('priority')}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {priorityLabel(p)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="tk-source" label={t('fields.source')}>
            {(aria) => (
              <Select {...aria} {...register('source')}>
                {SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {t(`source.${s}` as 'source.WEB')}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="tk-dept" label={t('fields.department')}>
            {(aria) => (
              <Select {...aria} {...register('departmentId')}>
                <option value="">{tc('fields.none')}</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>

        {canAssign ? (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <Field id="tk-assignee" label={t('fields.assignee')}>
              {(aria) => (
                <Select {...aria} {...register('assigneeId')}>
                  <option value="">{t('unassigned')}</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {!assigneeId && departmentId ? (
              <div className="flex items-start justify-between gap-3">
                <div>
                  <label htmlFor="tk-auto" className="text-sm font-medium">
                    {t('form.autoAssign')}
                  </label>
                  <p className="text-xs text-muted-foreground">{t('form.autoAssignHint')}</p>
                </div>
                <Switch id="tk-auto" checked={autoAssign} onCheckedChange={(v) => setValue('autoAssign', v)} />
              </div>
            ) : null}
          </div>
        ) : null}

        <Field id="tk-tags" label={t('fields.tags')} hint={t('form.tagsHint')} error={errors.tags?.message}>
          {(aria) => <Input {...aria} {...register('tags')} />}
        </Field>
      </form>
    </FormSheet>
  );
}
