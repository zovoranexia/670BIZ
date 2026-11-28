'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Lock, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { EmptyState, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useResource, useToast } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, fieldErrors, fromUnits, Money, nz, ServerError, toUnits, useAccountingError, useAccounts, type Account, type AccountType } from './lib';

interface Balances {
  asOf: string;
  currency: string;
  items: { id: string; balance: string }[];
}

interface Node {
  account: Account;
  children: Node[];
  /** Own balance plus all descendants (header accounts roll up). */
  total: bigint;
  depth: number;
}

function buildTree(accounts: Account[], own: Map<string, bigint>): Record<AccountType, Node[]> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const kids = new Map<string | null, Account[]>();
  for (const a of accounts) {
    const parent = a.parentId && byId.has(a.parentId) ? a.parentId : null;
    kids.set(parent, [...(kids.get(parent) ?? []), a]);
  }
  const make = (a: Account, depth: number): Node => {
    const children = (kids.get(a.id) ?? []).sort((x, y) => x.code.localeCompare(y.code)).map((c) => make(c, depth + 1));
    return { account: a, children, depth, total: children.reduce((s, c) => s + c.total, own.get(a.id) ?? 0n) };
  };
  const roots = (kids.get(null) ?? []).sort((x, y) => x.code.localeCompare(y.code));
  const out = {} as Record<AccountType, Node[]>;
  for (const t of ACCOUNT_TYPES) out[t] = roots.filter((r) => r.type === t).map((r) => make(r, 0));
  return out;
}

function flatten(nodes: Node[], match: (a: Account) => boolean): Node[] {
  const rows: Node[] = [];
  const visit = (n: Node): boolean => {
    const mine = match(n.account);
    const sub: Node[] = [];
    let any = false;
    const before = rows.length;
    rows.push(n);
    for (const c of n.children) if (visit(c)) any = true;
    void sub;
    if (!mine && !any) rows.length = before; // drop rows that neither match nor contain a match
    return mine || any;
  };
  for (const n of nodes) visit(n);
  return rows;
}

export function AccountsView() {
  const t = useTranslations('bo.accounting.accounts');
  const ta = useTranslations('bo.accounting');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const message = useAccountingError();
  const canCreate = useCan('account:create');
  const canUpdate = useCan('account:update');
  const canDelete = useCan('account:delete');
  const accounts = useAccounts();
  const balances = useResource<Balances>('accounting-accounts', '/accounting/accounts/balances');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<'' | AccountType>('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [editing, setEditing] = useState<Account | 'new' | null>(null);

  const remove = useApiMutation<Account>({
    resource: 'accounting-accounts',
    silentError: true,
    successMessage: tc('toast.deleted'),
    mutationFn: (a) => api(`/accounting/accounts/${a.id}`, { method: 'DELETE' }),
  });

  const currency = balances.data?.currency;
  const tree = useMemo(() => {
    const own = new Map((balances.data?.items ?? []).map((b) => [b.id, toUnits(b.balance)]));
    return buildTree(accounts.data ?? [], own);
  }, [accounts.data, balances.data]);

  const needle = search.trim().toLowerCase();
  const match = (a: Account) => {
    if (status === 'active' && !a.isActive) return false;
    if (status === 'inactive' && a.isActive) return false;
    if (needle && !`${a.code} ${a.name}`.toLowerCase().includes(needle)) return false;
    return true;
  };

  const loading = accounts.isLoading;
  const sections = ACCOUNT_TYPES.filter((ty) => !type || ty === type).map((ty) => ({ type: ty, rows: flatten(tree[ty], match) }));
  const total = sections.reduce((s, x) => s + x.rows.length, 0);

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </Button>
          ) : undefined
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('search')} aria-label={t('search')} className="h-9 pl-9" />
        </div>
        <Select aria-label={ta('common.type')} value={type} onChange={(e) => setType(e.target.value as '' | AccountType)} className="h-9 w-auto min-w-[9rem]">
          <option value="">{ta('common.allTypes')}</option>
          {ACCOUNT_TYPES.map((ty) => (
            <option key={ty} value={ty}>
              {ta(`types.${ty}`)}
            </option>
          ))}
        </Select>
        <Select aria-label={tc('fields.status')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="h-9 w-auto min-w-[9rem]">
          <option value="active">{t('showActive')}</option>
          <option value="inactive">{t('showInactive')}</option>
          <option value="all">{tc('fields.all')}</option>
        </Select>
      </div>

      {accounts.error ? (
        <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : loading ? (
        <div className="space-y-2" aria-busy="true" aria-label={tc('table.loading')}>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : total === 0 ? (
        <EmptyState title={needle ? tc('table.noResults') : t('empty')} />
      ) : (
        <div className="space-y-4">
          {sections.filter((s) => s.rows.length > 0).map((s) => (
            <section key={s.type} className="overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] border-collapse text-sm">
                  <caption className="bg-surface-sunken px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {ta(`types.${s.type}`)}
                    <span className="ml-2 font-normal normal-case">({s.rows.length})</span>
                  </caption>
                  <thead className="sr-only">
                    <tr>
                      <th scope="col">{t('code')}</th>
                      <th scope="col">{tc('fields.name')}</th>
                      <th scope="col">{t('balance')}</th>
                      <th scope="col">{tc('fields.status')}</th>
                      <th scope="col">{tc('actions.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {s.rows.map((n) => {
                      const a = n.account;
                      const locked = a.isSystem || !!a.systemKey;
                      return (
                        <tr key={a.id} className="hover:bg-surface-sunken/60">
                          <td className="tabular w-24 px-3 py-2 font-mono text-xs">{a.code}</td>
                          <td className="px-3 py-2" style={{ paddingLeft: `${0.75 + n.depth * 1.25}rem` }}>
                            <span className={a.isPostable ? '' : 'font-semibold'}>{a.name}</span>
                            {!a.isPostable ? <span className="ml-2 text-xs text-muted-foreground">{t('header')}</span> : null}
                            {locked ? (
                              <Badge tone="neutral" className="ml-2">
                                <Lock className="h-3 w-3" aria-hidden="true" />
                                {t('system')}
                              </Badge>
                            ) : null}
                            {a.subtype ? <span className="ml-2 hidden text-xs text-muted-foreground md:inline">{ta(`subtypes.${a.subtype as 'CASH'}`)}</span> : null}
                          </td>
                          <td className="px-3 py-2 text-right">{balances.data ? <Money value={fromUnits(n.total)} currency={currency} /> : <Skeleton className="ml-auto h-4 w-20" />}</td>
                          <td className="w-28 px-3 py-2">
                            <StatusBadge status={a.isActive ? 'ACTIVE' : 'INACTIVE'} label={a.isActive ? tc('fields.active') : tc('fields.inactive')} />
                          </td>
                          <td className="w-24 px-3 py-2">
                            <div className="flex justify-end gap-1">
                              {canUpdate ? (
                                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('editNamed', { name: `${a.code} ${a.name}` })} onClick={() => setEditing(a)}>
                                  <Pencil className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              ) : null}
                              {canDelete && !locked ? (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-danger"
                                  aria-label={t('deleteNamed', { name: `${a.code} ${a.name}` })}
                                  onClick={async () => {
                                    if (!(await confirm({ danger: true, body: t('deleteBody', { name: a.name }) }))) return;
                                    remove.mutate(a, { onError: (e) => toast.error(message(e)) });
                                  }}
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
      <AccountSheet account={editing === 'new' ? null : editing} open={editing !== null} onOpenChange={(o) => (o ? undefined : setEditing(null))} accounts={accounts.data ?? []} />
    </div>
  );
}

function descendants(accounts: Account[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of accounts) if (a.parentId && out.has(a.parentId) && !out.has(a.id)) (out.add(a.id), (grew = true));
  }
  return out;
}

function AccountSheet({ account, open, onOpenChange, accounts }: { account: Account | null; open: boolean; onOpenChange: (o: boolean) => void; accounts: Account[] }) {
  const t = useTranslations('bo.accounting.accounts');
  const ta = useTranslations('bo.accounting');
  const tc = useTranslations('bo.common');
  const message = useAccountingError();
  const [serverError, setServerError] = useState<string | null>(null);
  const locked = !!account && (account.isSystem || !!account.systemKey);

  const schema = useMemo(
    () =>
      z.object({
        code: z.string().trim().min(1, tc('errors.required')).max(20),
        name: z.string().trim().min(1, tc('errors.required')).max(120),
        type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
        subtype: z.string(),
        parentId: z.string(),
        description: z.string().trim().max(500),
        isPostable: z.boolean(),
        isActive: z.boolean(),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (a: Account | null): Values => ({
    code: a?.code ?? '', name: a?.name ?? '', type: a?.type ?? 'EXPENSE', subtype: a?.subtype ?? '', parentId: a?.parentId ?? '', description: a?.description ?? '', isPostable: a?.isPostable ?? true, isActive: a?.isActive ?? true,
  });
  const { register, handleSubmit, reset, setError, control, watch, setValue, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(account) });
  useEffect(() => {
    if (open) {
      reset(toValues(account));
      setServerError(null);
    }
  }, [open, account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const selType = watch('type');
  const blocked = useMemo(() => (account ? descendants(accounts, account.id) : new Set<string>()), [accounts, account]);
  const parents = accounts.filter((a) => a.type === selType && !blocked.has(a.id)).sort((x, y) => x.code.localeCompare(y.code));

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: 'accounting-accounts',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (body) => (account ? api(`/accounting/accounts/${account.id}`, { method: 'PATCH', body }) : api('/accounting/accounts', { method: 'POST', body })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    const body: Record<string, unknown> = account
      ? { name: v.name, description: nz(v.description) ?? '', subtype: v.subtype || undefined, parentId: v.parentId || null, ...(locked ? {} : { isPostable: v.isPostable, isActive: v.isActive }) }
      : { code: v.code, name: v.name, type: v.type, subtype: v.subtype || undefined, parentId: v.parentId || undefined, description: nz(v.description), isPostable: v.isPostable };
    mutation.mutate(body, {
      onError: (e) => {
        let handled = false;
        for (const [path, m] of Object.entries(fieldErrors(e))) {
          if (path in v) {
            setError(path as keyof Values, { message: m });
            handled = true;
          }
        }
        if (!handled) setServerError(message(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={account ? t('editTitle') : t('createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="account-form" disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="account-form" onSubmit={submit} noValidate className="space-y-3">
        <ServerError message={serverError} />
        {locked ? <p className="rounded-lg bg-surface-sunken px-3 py-2 text-sm text-muted-foreground">{t('systemHint')}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ac-code" label={t('code')} required error={err('code')} hint={account ? t('codeLocked') : undefined}>
            {(a) => <Input {...a} {...register('code')} disabled={!!account} className="font-mono" />}
          </Field>
          <Field id="ac-type" label={ta('common.type')} required error={err('type')} hint={account ? t('typeLocked') : undefined}>
            {(a) => (
              <Select {...a} {...register('type', { onChange: () => setValue('parentId', '') })} disabled={!!account}>
                {ACCOUNT_TYPES.map((ty) => (
                  <option key={ty} value={ty}>
                    {ta(`types.${ty}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field id="ac-name" label={tc('fields.name')} required error={err('name')}>
          {(a) => <Input {...a} {...register('name')} />}
        </Field>
        <Field id="ac-parent" label={t('parent')} error={err('parentId')} hint={t('parentHint')}>
          {(a) => (
            <Select {...a} {...register('parentId')}>
              <option value="">{t('noParent')}</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ac-subtype" label={t('subtype')} error={err('subtype')}>
          {(a) => (
            <Select {...a} {...register('subtype')}>
              <option value="">{tc('fields.none')}</option>
              {ACCOUNT_SUBTYPES.map((s) => (
                <option key={s} value={s}>
                  {ta(`subtypes.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ac-desc" label={tc('fields.description')} error={err('description')}>
          {(a) => <Textarea {...a} rows={3} {...register('description')} />}
        </Field>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
          <div>
            <label htmlFor="ac-postable" className="text-sm font-medium">
              {t('postable')}
            </label>
            <p className="text-xs text-muted-foreground">{t('postableHint')}</p>
          </div>
          <Controller control={control} name="isPostable" render={({ field }) => <Switch id="ac-postable" checked={field.value} onCheckedChange={field.onChange} disabled={locked} />} />
        </div>
        {account ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
            <label htmlFor="ac-active" className="text-sm font-medium">
              {tc('fields.active')}
            </label>
            <Controller control={control} name="isActive" render={({ field }) => <Switch id="ac-active" checked={field.value} onCheckedChange={field.onChange} disabled={locked} />} />
          </div>
        ) : null}
      </form>
    </FormSheet>
  );
}
