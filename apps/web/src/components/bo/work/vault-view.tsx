'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Copy, Eye, EyeOff, KeyRound, MoreHorizontal, Plus, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, useToast, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate } from '@/lib/format';
import { fieldErrors, nz, usePeople, type Person } from './work-common';

const TYPES = ['LOGIN', 'SECURE_NOTE', 'API_KEY', 'SERVER', 'LICENSE'] as const;
type VaultType = (typeof TYPES)[number];
/** How long a copied secret stays on the clipboard, and how long a revealed secret stays on screen. */
const CLIPBOARD_CLEAR_MS = 30_000;
const REVEAL_TIMEOUT_MS = 60_000;

interface VaultItem {
  id: string;
  name: string;
  type: VaultType;
  url: string | null;
  username: string | null;
  keyVersion: number;
  ownerId: string;
  isOwner: boolean;
  shareCount: number;
  createdAt: string;
  updatedAt: string;
  shares?: { userId: string; user: Person }[] | null;
}

// ------------------------------------------------------------------------------------------------ reveal
/**
 * The secret lives ONLY in this component's state (fetched with a plain request, never through the query cache),
 * is hidden by default, auto-hides after a minute and is dropped when the dialog closes.
 */
function RevealDialog({ item, onClose }: { item: VaultItem | null; onClose: () => void }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [secret, setSecret] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wipe = useCallback(() => {
    setSecret(null);
    setShown(false);
    setCopied(false);
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api<{ secret: string }>(`/work/vault/${item.id}/reveal`, { method: 'POST' })
      .then((r) => {
        if (cancelled) return;
        setSecret(r.secret);
        hideTimer.current = setTimeout(wipe, REVEAL_TIMEOUT_MS);
      })
      .catch((e) => !cancelled && setError(errorMessage(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      wipe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  const copy = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast.success(t('vault.reveal.copied', { seconds: CLIPBOARD_CLEAR_MS / 1000 }));
      if (clearTimer.current) clearTimeout(clearTimer.current);
      // Best effort: overwrite the clipboard so the secret does not linger.
      clearTimer.current = setTimeout(() => void navigator.clipboard.writeText('').catch(() => undefined), CLIPBOARD_CLEAR_MS);
    } catch {
      toast.error(t('vault.reveal.copyFailed'));
    }
  };

  return (
    <FormSheet
      open={item !== null}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={item ? t('vault.reveal.title', { name: item.name }) : ''}
      description={t('vault.reveal.audited')}
      footer={<Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.close')}</Button>}
    >
      <div className="space-y-4" aria-live="polite">
        {loading ? <p className="text-sm text-muted-foreground">{t('vault.reveal.loading')}</p> : null}
        {error ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{error}</p> : null}
        {item?.username ? <div><p className="text-xs text-muted-foreground">{t('vault.form.username')}</p><p className="font-medium">{item.username}</p></div> : null}
        {secret !== null ? (
          <div>
            <label htmlFor="vault-secret" className="mb-1.5 block text-sm font-medium">{t('vault.reveal.secret')}</label>
            <textarea
              id="vault-secret"
              readOnly
              rows={item?.type === 'SECURE_NOTE' ? 6 : 2}
              value={shown ? secret : '•'.repeat(Math.min(secret.length, 24))}
              className="w-full resize-none rounded-lg border border-border-strong bg-surface-sunken px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              autoComplete="off"
              spellCheck={false}
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setShown((s) => !s)} aria-pressed={shown}>
                {shown ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                {shown ? t('vault.reveal.hide') : t('vault.reveal.show')}
              </Button>
              <Button type="button" size="sm" onClick={() => void copy()}>
                <Copy className="h-4 w-4" aria-hidden="true" />
                {t('vault.reveal.copy')}
              </Button>
            </div>
            {copied ? <p className="mt-2 text-xs text-muted-foreground">{t('vault.reveal.clearNote', { seconds: CLIPBOARD_CLEAR_MS / 1000 })}</p> : null}
            <p className="mt-3 text-xs text-muted-foreground">{t('vault.reveal.autoHide', { seconds: REVEAL_TIMEOUT_MS / 1000 })}</p>
          </div>
        ) : !loading && !error ? <p className="text-sm text-muted-foreground">{t('vault.reveal.hidden')}</p> : null}
      </div>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ form
function VaultForm({ open, onClose, item }: { open: boolean; onClose: () => void; item: VaultItem | null }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!item;
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [showSecret, setShowSecret] = useState(false);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    return z.object({
      name: z.string().trim().min(1, req).max(160),
      type: z.enum(TYPES),
      url: z.string().trim().max(500),
      username: z.string().trim().max(200),
      secret: editing ? z.string().max(20000) : z.string().min(1, req).max(20000),
    });
  }, [tc, editing]);
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({ name: item?.name ?? '', type: item?.type ?? 'LOGIN', url: item?.url ?? '', username: item?.username ?? '', secret: '' });
  const { register, handleSubmit, reset, watch, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  useEffect(() => {
    // Also reset on close so a typed secret does not linger in form state after the sheet is gone.
    reset(open ? initial() : { name: '', type: 'LOGIN', url: '', username: '', secret: '' });
    if (open) {
      setServerError(null);
      setServerErrors({});
      setShowSecret(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);
  const type = watch('type');

  const save = useApiMutation<Record<string, unknown>>({
    resource: 'vault',
    silentError: true,
    mutationFn: (body) => (editing ? api(`/work/vault/${item!.id}`, { method: 'PATCH', body }) : api('/work/vault', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: onClose,
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    setServerErrors({});
    const body: Record<string, unknown> = { name: v.name, type: v.type, url: nz(v.url), username: nz(v.username) };
    if (v.secret) body.secret = v.secret;
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        setServerErrors(fe);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message ?? serverErrors[k];

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={editing ? t('vault.form.editTitle') : t('vault.form.createTitle')}
      description={t('vault.form.encryptedNote')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="submit" form="vault-form" size="sm" disabled={save.isPending}>{tc('actions.save')}</Button>
        </>
      }
    >
      <form id="vault-form" onSubmit={submit} noValidate className="space-y-4" autoComplete="off">
        {serverError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{serverError}</p> : null}
        <Field id="vf-name" label={t('vault.form.name')} required error={err('name')}>{(a) => <Input {...a} {...register('name')} autoComplete="off" />}</Field>
        <Field id="vf-type" label={t('vault.form.type')} error={err('type')}>
          {(a) => <Select {...a} {...register('type')}>{TYPES.map((x) => <option key={x} value={x}>{t(`vaultType.${x}` as 'vaultType.LOGIN')}</option>)}</Select>}
        </Field>
        <Field id="vf-url" label={t('vault.form.url')} error={err('url')}>{(a) => <Input {...a} {...register('url')} inputMode="url" autoComplete="off" />}</Field>
        <Field id="vf-user" label={t('vault.form.username')} error={err('username')}>{(a) => <Input {...a} {...register('username')} autoComplete="off" />}</Field>
        <Field id="vf-secret" label={type === 'SECURE_NOTE' ? t('vault.form.note') : t('vault.form.secret')} required={!editing} hint={editing ? t('vault.form.keepSecret') : undefined} error={err('secret')}>
          {(a) =>
            type === 'SECURE_NOTE' ? (
              <Textarea {...a} {...register('secret')} autoComplete="off" spellCheck={false} />
            ) : (
              <div className="flex gap-2">
                <Input {...a} {...register('secret')} type={showSecret ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} />
                <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" onClick={() => setShowSecret((s) => !s)} aria-label={showSecret ? t('vault.reveal.hide') : t('vault.reveal.show')} aria-pressed={showSecret}>
                  {showSecret ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </Button>
              </div>
            )
          }
        </Field>
      </form>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ share
function ShareSheet({ item, onClose }: { item: VaultItem | null; onClose: () => void }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const people = usePeople();
  const detail = useResource<VaultItem>('vault', item ? `/work/vault/${item.id}` : null);
  const [selected, setSelected] = useState<string[]>([]);
  const [seededFor, setSeededFor] = useState<string | null>(null);
  // Seed once per item, from fresh data: a previous item's selection (or a background refetch) must never be what Save sends.
  useEffect(() => {
    if (!item) {
      setSeededFor(null);
      setSelected([]);
      return;
    }
    if (detail.data?.id === item.id && detail.data.shares && !detail.isFetching && seededFor !== item.id) {
      setSeededFor(item.id);
      setSelected(detail.data.shares.map((s) => s.userId));
    }
  }, [item, detail.data, detail.isFetching, seededFor]);
  const save = useApiMutation<void>({
    resource: 'vault',
    mutationFn: () => api(`/work/vault/${item!.id}/shares`, { method: 'PUT', body: { userIds: selected } }),
    successMessage: tc('toast.updated'),
    onSuccess: onClose,
  });
  return (
    <FormSheet
      open={item !== null}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={item ? t('vault.share.title', { name: item.name }) : ''}
      description={t('vault.share.help')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="button" size="sm" onClick={() => save.mutate()} disabled={save.isPending || seededFor !== item?.id}>{tc('actions.save')}</Button>
        </>
      }
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t('vault.share.people')}</legend>
        <ul className="space-y-1">
          {(people.data?.items ?? []).filter((p) => p.id !== item?.ownerId).map((p) => (
            <li key={p.id}>
              <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-sunken">
                <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" checked={selected.includes(p.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id)))} />
                <span className="font-medium">{p.name}</span>
                <span className="text-muted-foreground">{p.email}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ list
export function VaultView() {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('vault:manage');
  const ls = useListState({ type: '' });
  const list = useList<VaultItem>('vault', '/work/vault', ls.params);
  const [form, setForm] = useState<{ item: VaultItem | null } | null>(null);
  const [reveal, setReveal] = useState<VaultItem | null>(null);
  const [share, setShare] = useState<VaultItem | null>(null);
  const remove = useApiMutation<VaultItem>({ resource: 'vault', mutationFn: (i) => api(`/work/vault/${i.id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted') });

  const cols: Column<VaultItem>[] = [
    { key: 'name', header: t('vault.cols.name'), cell: (i) => <span className="inline-flex items-center gap-2 font-semibold"><KeyRound className="h-4 w-4 text-muted-foreground" aria-hidden="true" />{i.name}</span> },
    { key: 'type', header: t('vault.cols.type'), hideBelow: 'sm', cell: (i) => <Badge tone="neutral">{t(`vaultType.${i.type}` as 'vaultType.LOGIN')}</Badge> },
    { key: 'username', header: t('vault.cols.username'), hideBelow: 'md', cell: (i) => i.username ?? <span className="text-muted-foreground">-</span> },
    { key: 'url', header: t('vault.cols.url'), hideBelow: 'lg', cell: (i) => (i.url ? <span className="line-clamp-1 break-all text-muted-foreground">{i.url}</span> : '-') },
    { key: 'shared', header: t('vault.cols.shared'), hideBelow: 'lg', cell: (i) => (i.shareCount ? t('vault.sharedWith', { count: i.shareCount }) : i.isOwner ? t('vault.private') : t('vault.sharedWithMe')) },
    { key: 'updated', header: t('vault.cols.updated'), hideBelow: 'lg', cell: (i) => formatDate(i.updatedAt, locale) },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (i) => (
        <span className="inline-flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setReveal(i)}>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {t('vault.reveal.action')}
          </Button>
          {canManage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`${tc('actions.actions')}: ${i.name}`}><MoreHorizontal className="h-4 w-4" aria-hidden="true" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setForm({ item: i })}>{tc('actions.edit')}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setShare(i)}>{t('vault.share.action')}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-danger" onSelect={async () => { if (await confirm({ danger: true, title: t('vault.deleteTitle'), body: t('vault.deleteBody') })) remove.mutate(i); }}>{tc('actions.delete')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('vault.title')}
        subtitle={t('vault.subtitle')}
        actions={canManage ? <Button size="sm" onClick={() => setForm({ item: null })}><Plus className="h-4 w-4" aria-hidden="true" />{t('vault.new')}</Button> : undefined}
      />
      <p className="mb-3 flex items-start gap-2 rounded-lg border border-border bg-surface-sunken p-3 text-sm text-muted-foreground"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t('vault.notice')}</p>
      <DataTable
        caption={t('vault.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(i) => i.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('vault.search')}
        emptyTitle={t('vault.empty')}
        emptyBody={canManage ? t('vault.emptyBody') : t('vault.emptyBodyReader')}
        toolbar={
          <Select aria-label={t('vault.cols.type')} className="h-9 w-auto" value={ls.filters.type} onChange={(e) => ls.setFilters({ type: e.target.value })}>
            <option value="">{tc('fields.all')}</option>
            {TYPES.map((x) => <option key={x} value={x}>{t(`vaultType.${x}` as 'vaultType.LOGIN')}</option>)}
          </Select>
        }
      />
      <VaultForm open={form !== null} onClose={() => setForm(null)} item={form?.item ?? null} />
      <RevealDialog item={reveal} onClose={() => setReveal(null)} />
      <ShareSheet item={share} onClose={() => setShare(null)} />
    </>
  );
}
