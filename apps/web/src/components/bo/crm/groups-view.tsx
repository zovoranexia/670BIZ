'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, useToast, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';
import { fieldErrors, nz, type CustomerGroup } from './crm-shared';

export function GroupsView() {
  const t = useTranslations('bo.crm.groups');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const canManage = useCan('customer_group:manage');
  const q = useResource<CustomerGroup[]>('crm-groups', '/crm/customer-groups');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<CustomerGroup | 'new' | null>(null);

  const rows = useMemo(() => (q.data ?? []).filter((g) => !search.trim() || g.name.toLowerCase().includes(search.trim().toLowerCase())), [q.data, search]);
  const remove = useApiMutation<CustomerGroup>({
    resource: ['crm-groups', 'contacts'],
    silentError: true,
    successMessage: tc('toast.deleted'),
    mutationFn: (g) => api(`/crm/customer-groups/${g.id}`, { method: 'DELETE' }),
  });

  const cols: Column<CustomerGroup>[] = [
    { key: 'name', header: t('name'), cell: (g) => <span className="font-semibold">{g.name}</span> },
    { key: 'desc', header: tc('fields.description'), hideBelow: 'md', cell: (g) => g.description ?? '' },
    { key: 'discount', header: t('discount'), align: 'right', cell: (g) => <span className="tabular">{Number(g.discountPercent)}%</span> },
    { key: 'members', header: t('members'), align: 'right', cell: (g) => <span className="tabular">{g._count?.contacts ?? 0}</span> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: tc('actions.actions'),
            align: 'right' as const,
            cell: (g: CustomerGroup) => (
              <div className="flex justify-end gap-1">
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('editNamed', { name: g.name })} onClick={() => setEditing(g)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-danger"
                  aria-label={t('deleteNamed', { name: g.name })}
                  onClick={async () => {
                    if (!(await confirm({ danger: true, body: t('deleteBody', { name: g.name }) }))) return;
                    remove.mutate(g, { onError: (e) => toast.error(e instanceof ApiError && e.code === 'GROUP_IN_USE' ? t('inUse') : message(e)) });
                  }}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('title')}
        columns={cols}
        data={q.data ? { items: rows, meta: { page: 1, pageSize: Math.max(rows.length, 1), total: rows.length, totalPages: 1 } } : undefined}
        loading={q.isLoading}
        fetching={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(g) => g.id}
        onPage={() => undefined}
        search={search}
        onSearch={setSearch}
        emptyTitle={t('empty')}
        emptyBody={t('emptyBody')}
      />
      <GroupSheet group={editing === 'new' ? null : editing} open={editing !== null} onOpenChange={(o) => (o ? undefined : setEditing(null))} />
    </div>
  );
}

function GroupSheet({ group, open, onOpenChange }: { group: CustomerGroup | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.crm.groups');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(100),
        description: z.string().trim().max(300),
        discountPercent: z.string().trim().refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) <= 100, t('errors.discount')),
      }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (g: CustomerGroup | null): Values => ({ name: g?.name ?? '', description: g?.description ?? '', discountPercent: g ? String(Number(g.discountPercent)) : '0' });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(group) });
  useEffect(() => {
    if (open) {
      reset(toValues(group));
      setServerError(null);
    }
  }, [open, group?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: ['crm-groups', 'contacts'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (body) => (group ? api(`/crm/customer-groups/${group.id}`, { method: 'PATCH', body }) : api('/crm/customer-groups', { method: 'POST', body })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { name: v.name, description: nz(v.description), discountPercent: v.discountPercent },
      {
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
      },
    );
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={group ? t('editTitle') : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="group-form" disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="group-form" onSubmit={submit} noValidate className="space-y-3">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="gr-name" label={t('name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <Field id="gr-desc" label={tc('fields.description')} error={err('description')}>
          {(a) => <Textarea {...a} rows={3} {...register('description')} />}
        </Field>
        <Field id="gr-discount" label={t('discount')} hint={t('discountHint')} error={err('discountPercent')}>
          {(a) => <Input {...a} inputMode="decimal" {...register('discountPercent')} />}
        </Field>
      </form>
    </FormSheet>
  );
}
