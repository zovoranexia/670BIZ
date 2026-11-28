'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { fieldErrors, nz } from './crm-shared';

export const TEMPLATE_VARIABLES = ['contact.name', 'contact.firstName', 'contact.lastName', 'contact.email', 'contact.phone', 'contact.company', 'org.name', 'unsubscribe_url'] as const;

export interface Template {
  id: string;
  name: string;
  channel: 'EMAIL' | 'SMS';
  locale: 'en' | 'pt' | 'tet' | 'id';
  subject: string | null;
  body: string;
  isSystem: boolean;
  isActive: boolean;
  key: string | null;
  updatedAt: string;
  _count?: { campaigns: number };
}
interface Preview {
  subject: string | null;
  text: string;
  html: string | null;
  segments: number | null;
}

const LOCALES = ['en', 'pt', 'tet', 'id'] as const;

export function TemplatesView() {
  const t = useTranslations('bo.marketing');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const message = useErrorMessage();
  const canManage = useCan('message_template:manage');
  const ls = useListState({ channel: '', active: '' });
  const list = useList<Template>('marketing-templates', '/marketing/templates', ls.params);
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [copyOf, setCopyOf] = useState<Template | null>(null);

  const remove = useApiMutation<Template>({ resource: 'marketing-templates', successMessage: tc('toast.deleted'), silentError: true, mutationFn: (x) => api(`/marketing/templates/${x.id}`, { method: 'DELETE' }) });

  const cols: Column<Template>[] = [
    {
      key: 'name',
      header: t('templates.columns.name'),
      cell: (x) => (
        <div className="min-w-0">
          <button type="button" className="text-left font-semibold hover:text-brand-primary hover:underline" onClick={() => setEditing(x)}>
            {x.name}
          </button>
          {x.subject ? <div className="truncate text-xs text-muted-foreground">{x.subject}</div> : null}
        </div>
      ),
    },
    { key: 'channel', header: t('templates.columns.channel'), cell: (x) => <Badge tone={x.channel === 'EMAIL' ? 'brand' : 'accent'}>{t(`channel.${x.channel}`)}</Badge> },
    { key: 'locale', header: t('templates.columns.language'), hideBelow: 'md', cell: (x) => t(`languages.${x.locale}`) },
    {
      key: 'status',
      header: tc('fields.status'),
      cell: (x) => (
        <div className="flex flex-wrap gap-1">
          <StatusBadge status={x.isActive ? 'ACTIVE' : 'INACTIVE'} label={x.isActive ? tc('fields.active') : tc('fields.inactive')} />
          {x.isSystem ? <Badge tone="info">{t('templates.system')}</Badge> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (x) => (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('templates.editNamed', { name: x.name })} onClick={() => setEditing(x)}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </Button>
          {canManage ? (
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('templates.duplicateNamed', { name: x.name })} onClick={() => setCopyOf(x)}>
              <Copy className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          {canManage && !x.isSystem ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-danger"
              aria-label={t('templates.deleteNamed', { name: x.name })}
              onClick={async () => {
                if (!(await confirm({ danger: true, body: t('templates.deleteBody', { name: x.name }) }))) return;
                remove.mutate(x, { onError: (e) => toast.error(message(e)) });
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('templates.title')}
        subtitle={t('templates.subtitle')}
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('templates.new')}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('templates.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(x) => x.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('templates.empty')}
        emptyBody={t('templates.emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('templates.columns.channel')} value={ls.filters.channel} onChange={(e) => ls.setFilters({ channel: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('templates.anyChannel')}</option>
              <option value="EMAIL">{t('channel.EMAIL')}</option>
              <option value="SMS">{t('channel.SMS')}</option>
            </Select>
            <Select aria-label={tc('fields.status')} value={ls.filters.active} onChange={(e) => ls.setFilters({ active: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('templates.anyStatus')}</option>
              <option value="true">{tc('fields.active')}</option>
              <option value="false">{tc('fields.inactive')}</option>
            </Select>
          </>
        }
      />
      <TemplateSheet
        template={editing === 'new' ? null : (editing ?? copyOf)}
        copy={editing === null && copyOf !== null}
        open={editing !== null || copyOf !== null}
        readOnly={!canManage}
        onOpenChange={(o) => {
          if (!o) {
            setEditing(null);
            setCopyOf(null);
          }
        }}
      />
    </div>
  );
}

function TemplateSheet({ template, copy, open, readOnly, onOpenChange }: { template: Template | null; copy: boolean; open: boolean; readOnly: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.marketing');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const editing = !!template && !copy;
  const [serverError, setServerError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const schema = useMemo(
    () =>
      z
        .object({
          name: z.string().trim().min(1, tc('errors.required')).max(120),
          channel: z.enum(['EMAIL', 'SMS']),
          locale: z.enum(LOCALES),
          subject: z.string().trim().max(300),
          body: z.string().trim().min(1, tc('errors.required')).max(20000),
          isActive: z.boolean(),
        })
        .superRefine((v, c) => {
          if (v.channel === 'EMAIL' && !v.subject) c.addIssue({ code: 'custom', path: ['subject'], message: t('templates.errors.subject') });
          if (v.channel === 'SMS' && v.body.length > 1600) c.addIssue({ code: 'custom', path: ['body'], message: t('templates.errors.smsLength') });
        }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (x: Template | null): Values => ({
    name: x ? (copy ? t('templates.copyName', { name: x.name }) : x.name) : '',
    channel: x?.channel ?? 'EMAIL',
    locale: x?.locale ?? 'en',
    subject: x?.subject ?? '',
    body: x?.body ?? '',
    isActive: x?.isActive ?? true,
  });
  const { register, handleSubmit, reset, watch, setValue, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(template) });
  useEffect(() => {
    if (open) {
      reset(toValues(template));
      setServerError(null);
    }
  }, [open, template?.id, copy]); // eslint-disable-line react-hooks/exhaustive-deps

  const channel = watch('channel');
  const subject = watch('subject');
  const body = watch('body');
  const isActive = watch('isActive');
  const bodyField = register('body');

  // Debounced live preview rendered by the server (so it matches exactly what recipients get).
  const [debounced, setDebounced] = useState({ channel, subject, body });
  useEffect(() => {
    const h = window.setTimeout(() => setDebounced({ channel, subject, body }), 400);
    return () => window.clearTimeout(h);
  }, [channel, subject, body]);
  const preview = useQuery({
    queryKey: boKey('marketing-templates', 'preview', debounced),
    queryFn: () => api<Preview>('/marketing/templates/preview', { method: 'POST', body: { channel: debounced.channel, subject: debounced.subject || null, body: debounced.body } }),
    enabled: open && debounced.body.trim() !== '',
    placeholderData: (prev) => prev,
  });

  const testSend = useMutation({
    mutationFn: () => api<{ to: string }>('/marketing/templates/test-send', { method: 'POST', body: { channel, subject: subject || null, body } }),
    onSuccess: (r) => toast.success(t('templates.testSent', { to: r.to })),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const save = useApiMutation<Record<string, unknown>>({
    resource: 'marketing-templates',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (b) => (editing ? api(`/marketing/templates/${template!.id}`, { method: 'PATCH', body: b }) : api('/marketing/templates', { method: 'POST', body: b })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    const payload: Record<string, unknown> = editing
      ? { name: v.name, locale: template!.isSystem ? undefined : v.locale, subject: template!.channel === 'EMAIL' ? v.subject : undefined, body: v.body, isActive: v.isActive }
      : { name: v.name, channel: v.channel, locale: v.locale, subject: v.channel === 'EMAIL' ? nz(v.subject) : null, body: v.body, isActive: v.isActive };
    save.mutate(payload, {
      onError: (e) => {
        const fe = fieldErrors(e);
        let handled = false;
        for (const [path, m] of Object.entries(fe)) {
          if (path in v) {
            setError(path as keyof Values, { message: m });
            handled = true;
          }
        }
        if (!handled) setServerError(errorMessage(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  const insert = (variable: string) => {
    const el = bodyRef.current;
    const token = `{{${variable}}}`;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + token + body.slice(end);
    setValue('body', next, { shouldDirty: true, shouldValidate: true });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const smsLen = body.length;
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={editing ? t('templates.editTitle') : t('templates.createTitle')}
      footer={
        <>
          {!readOnly ? (
            <Button variant="outline" className="mr-auto" disabled={testSend.isPending || !body.trim() || (channel === 'EMAIL' && !subject.trim())} onClick={() => testSend.mutate()}>
              <Send className="h-4 w-4" aria-hidden="true" />
              {t('templates.sendTest')}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {readOnly ? tc('actions.close') : tc('actions.cancel')}
          </Button>
          {!readOnly ? (
            <Button type="submit" form="template-form" disabled={save.isPending}>
              {tc('actions.save')}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <form id="template-form" onSubmit={submit} noValidate className="space-y-3">
          {serverError ? (
            <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
              {serverError}
            </p>
          ) : null}
          <fieldset disabled={readOnly} className="space-y-3">
            <Field id="tp-name" label={t('templates.columns.name')} required error={err('name')}>
              {(a) => <Input {...a} {...register('name')} />}
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="tp-channel" label={t('templates.columns.channel')}>
                {(a) => (
                  <Select {...a} {...register('channel')} disabled={editing || readOnly}>
                    <option value="EMAIL">{t('channel.EMAIL')}</option>
                    <option value="SMS">{t('channel.SMS')}</option>
                  </Select>
                )}
              </Field>
              <Field id="tp-locale" label={t('templates.columns.language')} error={err('locale')}>
                {(a) => (
                  <Select {...a} {...register('locale')} disabled={template?.isSystem || readOnly}>
                    {LOCALES.map((l) => (
                      <option key={l} value={l}>
                        {t(`languages.${l}`)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {channel === 'EMAIL' ? (
              <Field id="tp-subject" label={t('templates.subject')} required error={err('subject')}>
                {(a) => <Input {...a} {...register('subject')} />}
              </Field>
            ) : null}
            <Field id="tp-body" label={t('templates.body')} required hint={channel === 'SMS' ? t('templates.smsCount', { count: smsLen, segments: Math.max(1, Math.ceil(smsLen / 160)) }) : t('templates.plainTextHint')} error={err('body')}>
              {(a) => (
                <Textarea
                  {...a}
                  rows={10}
                  {...bodyField}
                  ref={(el) => {
                    bodyField.ref(el);
                    bodyRef.current = el;
                  }}
                />
              )}
            </Field>
            {!readOnly ? (
              <div>
                <p className="mb-1.5 text-xs font-semibold text-muted-foreground">{t('templates.variables')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATE_VARIABLES.map((v) => (
                    <button key={v} type="button" onClick={() => insert(v)} className="rounded-md border border-border-strong bg-surface px-2 py-1 font-mono text-xs hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {`{{${v}}}`}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
              <label htmlFor="tp-active" className="text-sm font-medium">
                {tc('fields.active')}
              </label>
              <Switch id="tp-active" checked={isActive} onCheckedChange={(c) => setValue('isActive', c, { shouldDirty: true })} />
            </div>
          </fieldset>
        </form>

        <section aria-labelledby="tp-preview" aria-live="polite" className="min-w-0">
          <h3 id="tp-preview" className="mb-2 text-sm font-semibold">
            {t('templates.preview')}
          </h3>
          <div className="rounded-xl border border-border bg-surface-sunken p-4">
            {!body.trim() ? (
              <p className="text-sm text-muted-foreground">{t('templates.previewEmpty')}</p>
            ) : preview.data ? (
              <div className="space-y-3 text-sm">
                {preview.data.subject !== null ? (
                  <p>
                    <span className="text-muted-foreground">{t('templates.subject')}: </span>
                    <strong>{preview.data.subject}</strong>
                  </p>
                ) : null}
                <pre className="whitespace-pre-wrap break-words font-sans">{preview.data.text}</pre>
                {preview.data.segments ? <p className="text-xs text-muted-foreground">{t('templates.segments', { count: preview.data.segments })}</p> : null}
              </div>
            ) : preview.isError ? (
              <p role="alert" className="text-sm text-danger">
                {errorMessage(preview.error)}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">{tc('table.loading')}</p>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{t('templates.previewNote')}</p>
        </section>
      </div>
    </FormSheet>
  );
}
