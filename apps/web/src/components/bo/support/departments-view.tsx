'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { Can, DataTable, FormSheet, PageHeader, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { fieldErrors, useLookups } from './support-shared';

interface Department {
  id: string;
  name: string;
  email: string | null;
  isPublic: boolean;
  isActive: boolean;
  members: { id: string; name: string; email: string }[];
  openTickets: number;
}

const FORM_ID = 'department-form';

export function DepartmentsView() {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canManage = useCan('support_department:manage');
  const ls = useListState({});
  const list = useList<Department>('departments', '/support/departments', ls.params);
  const [editing, setEditing] = useState<Department | null>(null);
  const [open, setOpen] = useState(false);
  const remove = useApiMutation<string>({ resource: ['departments', 'support-lookups'], silentError: true, mutationFn: (id) => api(`/support/departments/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const cols = useMemo<Column<Department>[]>(
    () => [
      { key: 'name', header: tc('fields.name'), cell: (r) => <span className="font-medium">{r.name}</span> },
      { key: 'email', header: tc('fields.email'), hideBelow: 'md', cell: (r) => r.email ?? <span className="text-muted-foreground">—</span> },
      {
        key: 'members',
        header: t('departments.members'),
        hideBelow: 'sm',
        cell: (r) => (r.members.length ? r.members.map((m) => m.name).join(', ') : <span className="text-muted-foreground">{t('departments.noMembers')}</span>),
      },
      { key: 'open', header: t('departments.openTickets'), align: 'right', hideBelow: 'md', cell: (r) => <span className="tabular">{r.openTickets}</span> },
      { key: 'public', header: t('departments.visibility'), hideBelow: 'lg', cell: (r) => (r.isPublic ? t('departments.public') : t('departments.internal')) },
      { key: 'status', header: tc('fields.status'), cell: (r) => <StatusBadge status={r.isActive ? 'ACTIVE' : 'INACTIVE'} label={r.isActive ? tc('fields.active') : tc('fields.inactive')} /> },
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
                aria-label={`${tc('actions.edit')}: ${r.name}`}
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
                aria-label={`${tc('actions.delete')}: ${r.name}`}
                onClick={async () => {
                  if (await confirm({ danger: true, body: t('departments.deleteBody') })) remove.mutate(r.id, { onError: (e) => toast.error(errorMessage(e)) });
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
        title={t('departments.title')}
        subtitle={t('departments.subtitle')}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/app/support/tickets">{t('title')}</Link>
            </Button>
            <Can permission="support_department:manage">
              <Button
                size="sm"
                onClick={() => {
                  setEditing(null);
                  setOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('departments.new')}
              </Button>
            </Can>
          </>
        }
      />
      <DataTable
        caption={t('departments.title')}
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
        emptyTitle={t('departments.empty')}
        emptyBody={t('departments.emptyBody')}
      />
      <DepartmentFormSheet open={open} onOpenChange={setOpen} department={editing} />
    </>
  );
}

function DepartmentFormSheet({ open, onOpenChange, department }: { open: boolean; onOpenChange: (o: boolean) => void; department: Department | null }) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const { agents, isLoading: agentsLoading } = useLookups(open);
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(2, tc('errors.required')).max(80),
        email: z.string().trim().max(200).refine((v) => !v || z.string().email().safeParse(v).success, t('form.errors.email')),
        isPublic: z.boolean(),
        isActive: z.boolean(),
        memberIds: z.array(z.string()),
      }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({ name: department?.name ?? '', email: department?.email ?? '', isPublic: department?.isPublic ?? true, isActive: department?.isActive ?? true, memberIds: department?.members.map((m) => m.id) ?? [] });
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { register, handleSubmit, reset, setValue, setError, watch, formState } = form;
  const { errors } = formState;
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
    }
  }, [open, department?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const memberIds = watch('memberIds');

  const save = useApiMutation<Values>({
    resource: ['departments', 'support-lookups'],
    silentError: true,
    successMessage: department ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => {
      // A member who can no longer work tickets is not listed above, so it cannot be unticked: drop it here or the API refuses every save with INVALID_MEMBER.
      const memberIds = !agentsLoading && agents.length ? v.memberIds.filter((id) => agents.some((a) => a.id === id)) : v.memberIds;
      const body = { name: v.name, email: v.email || null, isPublic: v.isPublic, isActive: v.isActive, memberIds };
      return department ? api(`/support/departments/${department.id}`, { method: 'PATCH', body }) : api('/support/departments', { method: 'POST', body });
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
      title={department ? t('departments.editTitle') : t('departments.new')}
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
        <Field id="dp-name" label={tc('fields.name')} required error={errors.name?.message}>
          {(aria) => <Input {...aria} maxLength={80} {...register('name')} />}
        </Field>
        <Field id="dp-email" label={tc('fields.email')} error={errors.email?.message}>
          {(aria) => <Input {...aria} type="email" {...register('email')} />}
        </Field>
        <fieldset className="rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t('departments.members')}</legend>
          <p className="mb-2 text-xs text-muted-foreground">{t('departments.membersHint')}</p>
          {agents.length === 0 ? <p className="text-sm text-muted-foreground">{t('departments.noAgents')}</p> : null}
          <ul className="space-y-1.5">
            {agents.map((a) => {
              const checked = memberIds.includes(a.id);
              return (
                <li key={a.id}>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setValue('memberIds', checked ? memberIds.filter((x) => x !== a.id) : [...memberIds, a.id], { shouldDirty: true })}
                      className="h-4 w-4 rounded border-border-strong accent-brand-primary"
                    />
                    <span className="font-medium">{a.name}</span>
                    <span className="text-xs text-muted-foreground">{a.email}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
          <div>
            <label htmlFor="dp-public" className="text-sm font-medium">
              {t('departments.publicLabel')}
            </label>
            <p className="text-xs text-muted-foreground">{t('departments.publicHint')}</p>
          </div>
          <Switch id="dp-public" checked={watch('isPublic')} onCheckedChange={(v) => setValue('isPublic', v)} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
          <label htmlFor="dp-active" className="text-sm font-medium">
            {tc('fields.active')}
          </label>
          <Switch id="dp-active" checked={watch('isActive')} onCheckedChange={(v) => setValue('isActive', v)} />
        </div>
      </form>
    </FormSheet>
  );
}
