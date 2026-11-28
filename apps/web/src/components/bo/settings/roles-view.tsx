'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, Copy, Eye, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { APP_MODULES, RESOURCES, type AppModuleKey } from '@670biz/shared';
import { DataTable, FormSheet, PageHeader, useCan, useConfirm, useResource, type Column, type Paged } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { fieldErrors, useRoleLabel, useSettingsError, useSettingsMutation } from './settings-ui';

export interface Role {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  organizationId: string | null;
  permissions: string[];
  memberCount?: number;
  assignable: boolean;
}

type Editor = { mode: 'create' | 'edit' | 'view'; role?: Role; prefill?: { name: string; description: string; permissions: string[]; dropped: number } };

const RESOURCE_ENTRIES = Object.entries(RESOURCES) as [string, { module: AppModuleKey; description: string; actions: readonly string[] }][];
const ALL_KEYS = RESOURCE_ENTRIES.flatMap(([r, d]) => d.actions.map((a) => `${r}:${a}`));

/** Resources grouped by module (declaration order), each with its action list. */
const GROUPS = APP_MODULES.map((m) => ({ module: m, resources: RESOURCE_ENTRIES.filter(([, d]) => d.module === m).map(([key, d]) => ({ key, actions: d.actions as readonly string[], description: d.description })) }))
  .filter((g) => g.resources.length > 0)
  .map((g) => ({ ...g, actions: [...new Set(g.resources.flatMap((r) => r.actions))] }));

const humanize = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export function RolesView() {
  const t = useTranslations('bo.settings.roles');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const roleLabel = useRoleLabel();
  const canManage = useCan('role:manage');
  const roles = useResource<Role[]>('roles', '/roles');
  const [editor, setEditor] = useState<Editor | null>(null);
  const { data: me } = useSession();
  const held = useMemo(() => new Set(me?.permissions ?? []), [me?.permissions]);
  const [search, setSearch] = useState('');

  const remove = useSettingsMutation<string>({ resource: ['roles', 'members'], mutationFn: (id) => api(`/roles/${id}`, { method: 'DELETE' }), successMessage: t('toast.deleted') });

  const data = useMemo<Paged<Role> | undefined>(() => {
    if (!roles.data) return undefined;
    const q = search.trim().toLowerCase();
    const items = q ? roles.data.filter((r) => roleLabel(r).toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q)) : roles.data;
    return { items, meta: { page: 1, pageSize: Math.max(items.length, 1), total: items.length, totalPages: 1 } };
  }, [roles.data, search, roleLabel]);

  const clone = (r: Role) => {
    const kept = r.permissions.filter((p) => held.has(p));
    setEditor({ mode: 'create', prefill: { name: t('cloneName', { name: roleLabel(r) }).slice(0, 60), description: r.description ?? '', permissions: kept, dropped: r.permissions.length - kept.length } });
  };
  const onDelete = async (r: Role) => {
    if (await confirm({ title: t('confirm.deleteTitle', { name: r.name }), body: t('confirm.deleteBody'), confirmLabel: tc('actions.delete'), danger: true })) remove.run(r.id);
  };

  const columns: Column<Role>[] = [
    {
      key: 'name',
      header: t('columns.role'),
      cell: (r) => (
        <div className="min-w-0">
          <button type="button" className="text-left font-semibold hover:text-brand-primary hover:underline" onClick={() => setEditor({ mode: r.isSystem || !canManage ? 'view' : 'edit', role: r })}>
            {roleLabel(r)}
          </button>
          {r.description ? <p className="line-clamp-2 max-w-md text-xs text-muted-foreground">{r.description}</p> : null}
        </div>
      ),
    },
    { key: 'type', header: t('columns.type'), cell: (r) => (r.isSystem ? <Badge tone="info">{t('typeSystem')}</Badge> : <Badge tone="brand">{t('typeCustom')}</Badge>) },
    { key: 'members', header: t('columns.members'), hideBelow: 'sm', align: 'right', cell: (r) => <span className="tabular">{r.memberCount ?? 0}</span> },
    { key: 'perms', header: t('columns.permissions'), hideBelow: 'sm', align: 'right', cell: (r) => <span className="tabular">{r.permissions.length}</span> },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (r) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={t('rowActions', { name: roleLabel(r) })}>
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {r.isSystem || !canManage ? (
              <DropdownMenuItem onSelect={() => setEditor({ mode: 'view', role: r })}><Eye className="mr-2 h-4 w-4" aria-hidden="true" />{t('actions.view')}</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => setEditor({ mode: 'edit', role: r })}><Pencil className="mr-2 h-4 w-4" aria-hidden="true" />{tc('actions.edit')}</DropdownMenuItem>
            )}
            {canManage ? <DropdownMenuItem onSelect={() => clone(r)}><Copy className="mr-2 h-4 w-4" aria-hidden="true" />{t('actions.clone')}</DropdownMenuItem> : null}
            {canManage && !r.isSystem ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-danger" disabled={(r.memberCount ?? 0) > 0} onSelect={() => void onDelete(r)}>
                  <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                  {(r.memberCount ?? 0) > 0 ? t('actions.deleteInUse') : tc('actions.delete')}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setEditor({ mode: 'create' })}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('actions.create')}
            </Button>
          ) : null
        }
      />
      <DataTable
        caption={t('title')}
        columns={columns}
        data={data}
        loading={roles.isLoading}
        fetching={roles.isFetching}
        error={roles.error}
        onRetry={() => void roles.refetch()}
        rowKey={(r) => r.id}
        onPage={() => undefined}
        search={search}
        onSearch={setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty')}
      />
      <RoleEditor editor={editor} onClose={() => setEditor(null)} held={held} />
    </div>
  );
}

// ------------------------------------------------------------------ editor

function RoleEditor({ editor, onClose, held }: { editor: Editor | null; onClose: () => void; held: ReadonlySet<string> }) {
  // Remount per target so form state always starts from the right role.
  const key = editor ? `${editor.mode}:${editor.role?.id ?? 'new'}:${editor.prefill?.name ?? ''}` : 'closed';
  return <RoleEditorInner key={key} editor={editor} onClose={onClose} held={held} />;
}

function RoleEditorInner({ editor, onClose, held }: { editor: Editor | null; onClose: () => void; held: ReadonlySet<string> }) {
  const t = useTranslations('bo.settings.roles');
  const tc = useTranslations('bo.common');
  const roleLabel = useRoleLabel();
  const errorMessage = useSettingsError();
  const base = editor?.role;
  const readOnly = editor?.mode === 'view';
  const [name, setName] = useState(editor?.prefill?.name ?? (base ? roleLabel(base) : ''));
  const [description, setDescription] = useState(editor?.prefill?.description ?? base?.description ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set(editor?.prefill?.permissions ?? base?.permissions ?? []));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useSettingsMutation<{ name: string; description: string | null; permissions: string[] }>({
    resource: ['roles', 'members'],
    mutationFn: (b) => (editor?.mode === 'edit' && base ? api(`/roles/${base.id}`, { method: 'PATCH', body: b }) : api('/roles', { method: 'POST', body: b })),
    successMessage: editor?.mode === 'edit' ? tc('toast.updated') : tc('toast.created'),
  });

  const ungrantableExisting = editor?.mode === 'edit' && base ? base.permissions.filter((p) => !held.has(p)).length : 0;
  const title = editor?.mode === 'create' ? t('editor.createTitle') : editor?.mode === 'edit' ? t('editor.editTitle', { name: base ? roleLabel(base) : '' }) : t('editor.viewTitle', { name: base ? roleLabel(base) : '' });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = tc('errors.required');
    if (name.trim().length > 60) next.name = t('editor.nameTooLong');
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    save.run(
      { name: name.trim(), description: description.trim() || null, permissions: [...selected].filter((k) => ALL_KEYS.includes(k)).sort() },
      {
        onSuccess: onClose,
        onError: (err) => {
          const fe = fieldErrors(err);
          setErrors(fe);
          setFormError(errorMessage(err));
        },
      },
    );
  };

  return (
    <FormSheet
      open={!!editor}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={title}
      description={readOnly ? (base?.isSystem ? t('editor.systemNote') : t('editor.viewOnlyNote')) : t('editor.description')}
      width="xl"
      footer={
        readOnly ? (
          <Button variant="outline" size="sm" type="button" onClick={onClose}>{tc('actions.close')}</Button>
        ) : (
          <>
            <Button variant="outline" size="sm" type="button" onClick={onClose}>{tc('actions.cancel')}</Button>
            <Button size="sm" type="submit" form="role-editor-form" disabled={save.isPending}>{save.isPending ? t('editor.saving') : tc('actions.save')}</Button>
          </>
        )
      }
    >
      <form id="role-editor-form" onSubmit={submit} noValidate className="grid gap-4">
        {formError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">{formError}</p> : null}
        {ungrantableExisting > 0 ? <p role="note" className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">{t('editor.escalationWarning', { count: ungrantableExisting })}</p> : null}
        {editor?.prefill && editor.prefill.dropped > 0 ? <p role="note" className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">{t('editor.droppedWarning', { count: editor.prefill.dropped })}</p> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="role-name" label={tc('fields.name')} required={!readOnly} error={errors.name}>{(a) => <Input {...a} value={name} onChange={(e) => setName(e.target.value)} readOnly={readOnly} maxLength={80} />}</Field>
          <Field id="role-desc" label={tc('fields.description')} error={errors.description}>{(a) => <Textarea {...a} value={description} onChange={(e) => setDescription(e.target.value)} readOnly={readOnly} rows={2} className="min-h-[44px]" maxLength={300} />}</Field>
        </div>
        <PermissionMatrix selected={selected} onChange={setSelected} held={held} readOnly={readOnly || (editor?.mode === 'edit' && ungrantableExisting > 0)} />
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------ matrix

function TriCheckbox({ checked, indeterminate, disabled, onChange, label, title }: { checked: boolean; indeterminate?: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string; title?: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      title={title}
      checked={checked}
      disabled={disabled}
      ref={(el) => {
        if (el) el.indeterminate = !!indeterminate && !checked;
      }}
      onChange={(e) => onChange(e.target.checked)}
      className="h-4 w-4 cursor-pointer rounded border-border-strong accent-[rgb(var(--brand-primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
    />
  );
}

function PermissionMatrix({ selected, onChange, held, readOnly }: { selected: Set<string>; onChange: (s: Set<string>) => void; held: ReadonlySet<string>; readOnly: boolean }) {
  const t = useTranslations('bo.settings.roles');
  const tm = useTranslations('bo.settings.modules.names');
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set(['CORE']));

  const resLabel = (key: string) => (t.has(`resources.${key}` as never) ? t(`resources.${key}` as 'resources.user') : humanize(key));
  const actLabel = (a: string) => (t.has(`perm.${a}` as never) ? t(`perm.${a}` as 'perm.read') : humanize(a));
  const modLabel = (m: string) => (tm.has(m as never) ? tm(m as 'CORE') : humanize(m.toLowerCase()));
  const grantable = (k: string) => !readOnly && held.has(k);

  const q = filter.trim().toLowerCase();
  const groups = useMemo(
    () =>
      GROUPS.map((g) => ({ ...g, visible: q ? g.resources.filter((r) => resLabel(r.key).toLowerCase().includes(q) || r.key.includes(q)) : g.resources })).filter((g) => g.visible.length > 0), // eslint-disable-line react-hooks/exhaustive-deps
    [q, t],
  );

  const apply = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    for (const k of keys) if (grantable(k)) (on ? next.add(k) : next.delete(k));
    onChange(next);
  };
  const toggleOpen = (m: string) =>
    setOpen((cur) => {
      const n = new Set(cur);
      if (n.has(m)) n.delete(m);
      else n.add(m);
      return n;
    });

  return (
    <section aria-labelledby="matrix-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="matrix-title" className="font-display text-base font-bold">{t('matrix.title')}</h3>
          <p className="text-xs text-muted-foreground" aria-live="polite">{t('matrix.count', { count: selected.size, total: ALL_KEYS.length })}</p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('matrix.filter')} aria-label={t('matrix.filter')} className="h-9 pl-9" />
        </div>
      </div>
      {!readOnly ? <p className="mb-3 text-xs text-muted-foreground">{t('matrix.heldNote')}</p> : null}
      {groups.length === 0 ? <p className="rounded-lg border border-dashed border-border-strong p-6 text-center text-sm text-muted-foreground">{t('matrix.noMatch')}</p> : null}
      <div className="space-y-3">
        {groups.map((g) => {
          const keys = g.resources.flatMap((r) => r.actions.map((a) => `${r.key}:${a}`));
          const count = keys.filter((k) => selected.has(k)).length;
          const expanded = !!q || open.has(g.module);
          const grantableKeys = keys.filter(grantable);
          const allOn = grantableKeys.length > 0 && grantableKeys.every((k) => selected.has(k));
          return (
            <div key={g.module} className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between gap-2 bg-surface-sunken px-3 py-2">
                <button type="button" aria-expanded={expanded} aria-controls={`mod-${g.module}`} onClick={() => toggleOpen(g.module)} className="flex min-w-0 items-center gap-2 text-left text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {expanded ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  <span className="truncate">{modLabel(g.module)}</span>
                  <Badge tone={count ? 'brand' : 'neutral'} className="tabular">{count}/{keys.length}</Badge>
                </button>
                {!readOnly ? (
                  <Button type="button" variant="ghost" size="sm" className="h-8 shrink-0 px-2 text-xs" disabled={grantableKeys.length === 0} onClick={() => apply(keys, !allOn)}>
                    {allOn ? t('matrix.clearModule') : t('matrix.selectModule')}
                  </Button>
                ) : null}
              </div>
              {expanded ? (
                <div id={`mod-${g.module}`} className="overflow-x-auto">
                  <table className="w-full min-w-[28rem] border-collapse text-sm">
                    <caption className="sr-only">{t('matrix.caption', { module: modLabel(g.module) })}</caption>
                    <thead>
                      <tr className="border-b border-border text-xs text-muted-foreground">
                        <th scope="col" className="px-3 py-2 text-left font-semibold">{t('matrix.resource')}</th>
                        <th scope="col" className="w-10 px-1 py-2 text-center font-semibold"><span className="sr-only">{t('matrix.rowAll')}</span></th>
                        {g.actions.map((a) => {
                          const colKeys = g.visible.filter((r) => r.actions.includes(a)).map((r) => `${r.key}:${a}`);
                          const colGrantable = colKeys.filter(grantable);
                          const colOn = colGrantable.length > 0 && colGrantable.every((k) => selected.has(k));
                          const colSome = colKeys.some((k) => selected.has(k));
                          return (
                            <th key={a} scope="col" className="px-2 py-2 text-center font-semibold">
                              <div className="flex flex-col items-center gap-1">
                                <span className="whitespace-nowrap">{actLabel(a)}</span>
                                {!readOnly ? <TriCheckbox checked={colOn} indeterminate={colSome} disabled={colGrantable.length === 0} onChange={(v) => apply(colKeys, v)} label={t('matrix.colAll', { action: actLabel(a) })} /> : null}
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {g.visible.map((r) => {
                        const rowKeys = r.actions.map((a) => `${r.key}:${a}`);
                        const rowGrantable = rowKeys.filter(grantable);
                        const rowOn = rowGrantable.length > 0 && rowGrantable.every((k) => selected.has(k));
                        const rowSome = rowKeys.some((k) => selected.has(k));
                        return (
                          <tr key={r.key} className="hover:bg-surface-sunken/60">
                            <th scope="row" className="px-3 py-2 text-left font-medium" title={r.description}>{resLabel(r.key)}</th>
                            <td className="px-1 py-2 text-center">
                              {!readOnly ? <TriCheckbox checked={rowOn} indeterminate={rowSome} disabled={rowGrantable.length === 0} onChange={(v) => apply(rowKeys, v)} label={t('matrix.rowAllFor', { resource: resLabel(r.key) })} /> : null}
                            </td>
                            {g.actions.map((a) => {
                              const k = `${r.key}:${a}`;
                              if (!r.actions.includes(a)) return <td key={a} className="px-2 py-2 text-center text-muted-foreground/40" aria-hidden="true">-</td>;
                              const lacking = !readOnly && !held.has(k);
                              return (
                                <td key={a} className={cn('px-2 py-2 text-center', lacking ? 'bg-surface-sunken/50' : '')}>
                                  <TriCheckbox
                                    checked={selected.has(k)}
                                    disabled={!grantable(k)}
                                    title={lacking ? t('matrix.notHeld') : undefined}
                                    label={t('matrix.cell', { resource: resLabel(r.key), action: actLabel(a) })}
                                    onChange={(v) => apply([k], v)}
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
