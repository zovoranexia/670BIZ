'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { boKey, Can, DataTable, FormSheet, PageHeader, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { fieldErrors, useLookups } from './support-shared';

interface Canned {
  id: string;
  title: string;
  shortcut: string | null;
  body: string;
  departmentId: string | null;
  isShared: boolean;
  department?: { id: string; name: string } | null;
}
interface CannedList {
  variables?: string[];
}

const FORM_ID = 'canned-form';
const VARIABLES = ['ticket.number', 'ticket.subject', 'ticket.status', 'ticket.priority', 'contact.name', 'contact.email', 'agent.name', 'agent.email', 'org.name', 'date.today'];
const token = (v: string) => `{{${v}}}`;

export function CannedRepliesView() {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canManage = useCan('canned_reply:manage');
  const ls = useListState({});
  const list = useList<Canned>('canned', '/support/canned-replies', ls.params);
  const [editing, setEditing] = useState<Canned | null>(null);
  const [open, setOpen] = useState(false);
  const remove = useApiMutation<string>({ resource: 'canned', mutationFn: (id) => api(`/support/canned-replies/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });
  const variables = (list.data as CannedList | undefined)?.variables ?? VARIABLES;

  const cols = useMemo<Column<Canned>[]>(
    () => [
      { key: 'title', header: t('canned.columns.title'), cell: (r) => <span className="font-medium">{r.title}</span> },
      { key: 'shortcut', header: t('canned.columns.shortcut'), cell: (r) => (r.shortcut ? <code className="rounded bg-surface-sunken px-1.5 py-0.5 text-xs">{r.shortcut}</code> : <span className="text-muted-foreground">—</span>) },
      { key: 'body', header: t('canned.columns.preview'), hideBelow: 'md', className: 'max-w-[22rem]', cell: (r) => <span className="line-clamp-1 text-muted-foreground">{r.body}</span> },
      { key: 'department', header: t('fields.department'), hideBelow: 'lg', cell: (r) => r.department?.name ?? <span className="text-muted-foreground">{t('canned.allDepartments')}</span> },
      { key: 'shared', header: t('canned.columns.visibility'), hideBelow: 'sm', cell: (r) => <StatusBadge status={r.isShared ? 'ACTIVE' : 'INACTIVE'} label={r.isShared ? t('canned.shared') : t('canned.private')} /> },
      {
        key: 'actions',
        header: tc('actions.actions'),
        align: 'right',
        cell: (r) =>
          canManage ? (
            <div className="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0"
                aria-label={`${tc('actions.edit')}: ${r.title}`}
                onClick={() => {
                  setEditing(r);
                  setOpen(true);
                }}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-danger"
                aria-label={`${tc('actions.delete')}: ${r.title}`}
                onClick={async () => {
                  if (await confirm({ danger: true })) remove.mutate(r.id, { onError: (e) => toast.error(errorMessage(e)) });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : null,
      },
    ],
    [t, tc, canManage, confirm, remove, toast, errorMessage],
  );

  return (
    <>
      <PageHeader
        title={t('canned.title')}
        subtitle={t('canned.subtitle')}
        actions={
          <Can permission="canned_reply:manage">
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('canned.new')}
            </Button>
          </Can>
        }
      />
      <DataTable
        caption={t('canned.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('canned.empty')}
        emptyBody={t('canned.emptyBody')}
      />
      <CannedFormSheet open={open} onOpenChange={setOpen} reply={editing} variables={variables} />
    </>
  );
}

function CannedFormSheet({ open, onOpenChange, reply, variables }: { open: boolean; onOpenChange: (o: boolean) => void; reply: Canned | null; variables: string[] }) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const { departments } = useLookups(open);
  const [serverError, setServerError] = useState<string | null>(null);
  const [debounced, setDebounced] = useState('');
  const area = useRef<HTMLTextAreaElement | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        title: z.string().trim().min(2, tc('errors.required')).max(120),
        shortcut: z.string().trim().max(31).refine((v) => !v || /^\/?[A-Za-z0-9][A-Za-z0-9_-]{0,29}$/.test(v), t('canned.errors.shortcut')),
        body: z.string().trim().min(1, tc('errors.required')).max(10_000),
        departmentId: z.string(),
        isShared: z.boolean(),
      }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({ title: reply?.title ?? '', shortcut: reply?.shortcut ?? '', body: reply?.body ?? '', departmentId: reply?.departmentId ?? '', isShared: reply?.isShared ?? true });
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { register, handleSubmit, reset, setValue, setError, watch, getValues, formState } = form;
  const { errors } = formState;
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
    }
  }, [open, reply?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = watch('body');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(body), 400);
    return () => clearTimeout(h);
  }, [body]);
  const preview = useQuery({
    queryKey: boKey('canned-preview', debounced),
    queryFn: () => api<{ body: string; unknown: string[] }>('/support/canned-replies/render', { method: 'POST', body: { body: debounced } }),
    enabled: open && debounced.trim().length > 0,
    staleTime: 30_000,
  });

  const bodyReg = register('body');
  const insertVar = (v: string) => {
    const el = area.current;
    const cur = getValues('body');
    const start = el?.selectionStart ?? cur.length;
    const end = el?.selectionEnd ?? cur.length;
    setValue('body', cur.slice(0, start) + token(v) + cur.slice(end), { shouldDirty: true });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token(v).length, start + token(v).length);
    });
  };

  const save = useApiMutation<Values>({
    resource: ['canned'],
    silentError: true,
    successMessage: reply ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => {
      const payload = { title: v.title, body: v.body, isShared: v.isShared, shortcut: v.shortcut || null, departmentId: v.departmentId || null };
      return reply ? api(`/support/canned-replies/${reply.id}`, { method: 'PATCH', body: payload }) : api('/support/canned-replies', { method: 'POST', body: payload });
    },
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    save.mutate(v, {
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
      title={reply ? t('canned.editTitle') : t('canned.new')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {tc('actions.save')}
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
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="cr-title" label={t('canned.columns.title')} required error={errors.title?.message}>
            {(aria) => <Input {...aria} maxLength={120} {...register('title')} />}
          </Field>
          <Field id="cr-shortcut" label={t('canned.columns.shortcut')} error={errors.shortcut?.message} hint={t('canned.shortcutHint')}>
            {(aria) => <Input {...aria} placeholder="/refund" autoComplete="off" {...register('shortcut')} />}
          </Field>
        </div>
        <Field id="cr-dept" label={t('fields.department')}>
          {(aria) => (
            <Select {...aria} {...register('departmentId')}>
              <option value="">{t('canned.allDepartments')}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="cr-body" label={t('canned.body')} required error={errors.body?.message}>
          {(aria) => (
            <Textarea
              {...aria}
              rows={7}
              maxLength={10_000}
              {...bodyReg}
              ref={(el) => {
                bodyReg.ref(el);
                area.current = el;
              }}
            />
          )}
        </Field>
        <div>
          <p className="mb-1.5 text-sm font-medium" id="cr-vars-label">
            {t('canned.variables')}
          </p>
          <ul aria-labelledby="cr-vars-label" className="flex flex-wrap gap-1.5">
            {variables.map((v) => (
              <li key={v}>
                <button type="button" onClick={() => insertVar(v)} className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t('canned.insertVariable', { name: v })}>
                  {token(v)}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div aria-live="polite" className="rounded-lg border border-border bg-surface-sunken p-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('canned.preview')}</p>
          {preview.data ? (
            <>
              <p className="whitespace-pre-wrap break-words text-sm">{preview.data.body}</p>
              {preview.data.unknown.length ? <p className="mt-2 text-xs font-medium text-warning">{t('canned.unknownVars', { names: preview.data.unknown.map(token).join(', ') })}</p> : null}
              <p className="mt-2 text-xs text-muted-foreground">{t('canned.previewNote')}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{preview.isError ? tc('errors.generic') : t('canned.previewEmpty')}</p>
          )}
        </div>
        <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
          <div>
            <label htmlFor="cr-shared" className="text-sm font-medium">
              {t('canned.sharedLabel')}
            </label>
            <p className="text-xs text-muted-foreground">{t('canned.sharedHint')}</p>
          </div>
          <Switch id="cr-shared" checked={watch('isShared')} onCheckedChange={(v) => setValue('isShared', v)} />
        </div>
      </form>
    </FormSheet>
  );
}
