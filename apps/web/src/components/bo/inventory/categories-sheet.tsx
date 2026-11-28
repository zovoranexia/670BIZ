'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pencil, Trash2 } from 'lucide-react';
import { FormSheet, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import type { Category } from './inventory-shared';

/** Product categories: add, rename, move under another category, delete (when empty). */
export function CategoriesSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.inventory.categories');
  const tc = useTranslations('bo.common');
  const message = useErrorMessage();
  const confirm = useConfirm();
  const canCreate = useCan('product:create');
  const canUpdate = useCan('product:update');
  const canDelete = useCan('product:delete');
  const cats = useResource<Category[]>('products', open ? '/inventory/categories' : null, ['categories']);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [editing, setEditing] = useState<Category | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName('');
    setParentId('');
    setEditing(null);
  };
  const save = useApiMutation<void>({
    resource: ['products', 'inventory-lookups'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: async () => {
      const body = { name: name.trim(), parentId: parentId || null };
      if (editing) await api(`/inventory/categories/${editing.id}`, { method: 'PATCH', body });
      else await api('/inventory/categories', { method: 'POST', body });
    },
    onSuccess: reset,
  });
  const remove = useApiMutation<string>({ resource: ['products', 'inventory-lookups'], mutationFn: (id) => api(`/inventory/categories/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const list = cats.data ?? [];
  const byId = new Map(list.map((c) => [c.id, c]));
  const label = (c: Category) => (c.parentId && byId.get(c.parentId) ? `${byId.get(c.parentId)!.name} / ${c.name}` : c.name);

  return (
    <FormSheet open={open} onOpenChange={(o) => (reset(), setError(null), onOpenChange(o))} title={t('title')} description={t('description')} footer={<Button variant="outline" onClick={() => onOpenChange(false)}>{tc('actions.close')}</Button>}>
      <div className="space-y-5">
        {canCreate || canUpdate ? (
          <form
            className="space-y-3 rounded-xl border border-border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              setError(null);
              save.mutate(undefined, { onError: (er) => setError(message(er)) });
            }}
          >
            <p className="text-sm font-semibold">{editing ? t('edit') : t('add')}</p>
            <div>
              <Label htmlFor="cat-name">{t('name')}</Label>
              <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </div>
            <div>
              <Label htmlFor="cat-parent">{t('parent')}</Label>
              <Select id="cat-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                <option value="">{t('noParent')}</option>
                {list.filter((c) => c.id !== editing?.id).map((c) => (
                  <option key={c.id} value={c.id}>
                    {label(c)}
                  </option>
                ))}
              </Select>
            </div>
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={save.isPending || !name.trim() || (editing ? !canUpdate : !canCreate)}>
                {tc('actions.save')}
              </Button>
              {editing ? (
                <Button type="button" size="sm" variant="outline" onClick={reset}>
                  {tc('actions.cancel')}
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        {cats.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {list.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {label(c)} <span className="text-xs text-muted-foreground">({t('products', { count: c.productCount ?? 0 })})</span>
                </span>
                <span className="flex gap-1">
                  {canUpdate ? (
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`${tc('actions.edit')}: ${c.name}`} onClick={() => (setEditing(c), setName(c.name), setParentId(c.parentId ?? ''), setError(null))}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                  {canDelete ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-danger"
                      aria-label={`${tc('actions.delete')}: ${c.name}`}
                      onClick={async () => {
                        if (await confirm({ danger: true })) remove.mutate(c.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </FormSheet>
  );
}
