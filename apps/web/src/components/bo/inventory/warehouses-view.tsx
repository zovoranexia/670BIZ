'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { Can, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, EmptyState } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { ApiError, api } from '@/lib/http';
import { formatMoney } from '@/lib/format';
import { fieldErrors, formatQty, useInventoryLookups, type Warehouse } from './inventory-shared';

function WarehouseSheet({ open, onOpenChange, warehouse }: { open: boolean; onOpenChange: (o: boolean) => void; warehouse: Warehouse | null }) {
  const t = useTranslations('bo.inventory.warehouses');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const editing = !!warehouse;
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = z.object({ name: z.string().trim().min(1, tc('errors.required')).max(120), code: z.string().trim().min(1, tc('errors.required')).max(20), address: z.string().trim().max(300), isDefault: z.boolean() });
  type Values = z.infer<typeof schema>;
  const toValues = (w: Warehouse | null): Values => ({ name: w?.name ?? '', code: w?.code ?? '', address: w?.address ?? '', isDefault: w?.isDefault ?? false });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(warehouse) });
  useEffect(() => {
    if (open) {
      reset(toValues(warehouse));
      setServerError(null);
    }
  }, [open, warehouse?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  const save = useApiMutation<Record<string, unknown>>({
    resource: ['warehouses', 'stock'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (b) => (editing ? api(`/inventory/warehouses/${warehouse!.id}`, { method: 'PATCH', body: b }) : api('/inventory/warehouses', { method: 'POST', body: b })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    const body: Record<string, unknown> = { name: v.name, code: v.code, address: v.address || null };
    if (!(editing && warehouse!.isDefault)) body.isDefault = v.isDefault;
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const first = Object.entries(fe).find(([p]) => p in v);
        if (first) setError(first[0] as keyof Values, { message: first[1] });
        else if (e instanceof ApiError && e.code === 'DUPLICATE_CODE') setError('code', { message: e.message });
        else setServerError(message(e));
      },
    });
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('editTitle') : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="warehouse-form" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="warehouse-form" onSubmit={submit} noValidate className="space-y-3">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="wh-name" label={tc('fields.name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <Field id="wh-code" label={t('code')} required hint={t('codeHint')} error={err('code')}>
          {(a) => <Input {...a} {...register('code')} className="uppercase" />}
        </Field>
        <Field id="wh-addr" label={tc('fields.address')} error={err('address')}>
          {(a) => <Input {...a} {...register('address')} />}
        </Field>
        {!(editing && warehouse!.isDefault) ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" {...register('isDefault')} /> {t('makeDefault')}
          </label>
        ) : (
          <p className="text-xs text-muted-foreground">{t('isDefaultHint')}</p>
        )}
      </form>
    </FormSheet>
  );
}

export function WarehousesView() {
  const t = useTranslations('bo.inventory.warehouses');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const confirm = useConfirm();
  const canManage = useCan('warehouse:manage');
  const lookups = useInventoryLookups();
  const cur = lookups.data?.currency ?? 'USD';
  const list = useResource<Warehouse[]>('warehouses', '/inventory/warehouses');
  const [sheet, setSheet] = useState<{ warehouse: Warehouse | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const act = useApiMutation<{ id: string; kind: 'default' | 'deactivate' | 'activate' | 'delete' }>({
    resource: ['warehouses', 'stock', 'inventory-lookups'],
    silentError: true,
    mutationFn: ({ id, kind }) => {
      if (kind === 'default') return api(`/inventory/warehouses/${id}/make-default`, { method: 'POST' });
      if (kind === 'delete') return api(`/inventory/warehouses/${id}`, { method: 'DELETE' });
      return api(`/inventory/warehouses/${id}`, { method: 'PATCH', body: { isActive: kind === 'activate' } });
    },
    successMessage: tc('toast.saved'),
  });
  const run = (id: string, kind: 'default' | 'deactivate' | 'activate' | 'delete') => {
    setNotice(null);
    act.mutate({ id, kind }, { onError: (e) => setNotice(e instanceof ApiError && e.message ? e.message : message(e)) });
  };

  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  const rows = list.data ?? [];

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Can permission="warehouse:manage">
            <Button size="sm" onClick={() => setSheet({ warehouse: null })}>
              <Plus className="h-4 w-4" aria-hidden="true" /> {t('new')}
            </Button>
          </Can>
        }
      />
      <div aria-live="polite">
        {notice ? (
          <p role="alert" className="mb-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {notice}
          </p>
        ) : null}
      </div>
      {list.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <EmptyState title={t('empty')}>{t('emptyBody')}</EmptyState>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <caption className="sr-only">{t('title')}</caption>
              <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.name')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right">{t('products')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right">{t('units')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right">{t('value')}</th>
                  <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.status')}</th>
                  {canManage ? <th scope="col" className="px-3 py-2.5 text-right">{tc('actions.actions')}</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((w) => (
                  <tr key={w.id}>
                    <td className="px-3 py-2.5">
                      <span className="font-semibold">{w.name}</span> <span className="font-mono text-xs text-muted-foreground">{w.code}</span>
                      {w.isDefault ? (
                        <Badge tone="brand" className="ml-2">
                          <Star className="h-3 w-3" aria-hidden="true" /> {t('default')}
                        </Badge>
                      ) : null}
                      {w.address ? <span className="block text-xs text-muted-foreground">{w.address}</span> : null}
                    </td>
                    <td className="tabular px-3 py-2.5 text-right">{w.stock.products}</td>
                    <td className="tabular px-3 py-2.5 text-right">{formatQty(w.stock.units)}</td>
                    <td className="tabular px-3 py-2.5 text-right">{formatMoney(w.stock.value, cur)}</td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={w.isActive ? 'ACTIVE' : 'INACTIVE'} label={w.isActive ? tc('fields.active') : tc('fields.inactive')} />
                    </td>
                    {canManage ? (
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`${tc('actions.edit')}: ${w.name}`} onClick={() => setSheet({ warehouse: w })}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          {!w.isDefault && w.isActive ? (
                            <Button variant="ghost" size="sm" onClick={() => run(w.id, 'default')}>
                              {t('makeDefaultAction')}
                            </Button>
                          ) : null}
                          {!w.isDefault ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={async () => {
                                if (w.isActive) {
                                  if (await confirm({ title: t('deactivateTitle'), body: t('deactivateBody'), confirmLabel: t('deactivate') })) run(w.id, 'deactivate');
                                } else run(w.id, 'activate');
                              }}
                            >
                              {w.isActive ? t('deactivate') : t('activate')}
                            </Button>
                          ) : null}
                          {!w.isDefault ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-danger"
                              aria-label={`${tc('actions.delete')}: ${w.name}`}
                              onClick={async () => {
                                if (await confirm({ danger: true, title: t('deleteTitle'), body: t('deleteBody') })) run(w.id, 'delete');
                              }}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <WarehouseSheet open={sheet !== null} onOpenChange={(o) => (o ? undefined : setSheet(null))} warehouse={sheet?.warehouse ?? null} />
    </>
  );
}
