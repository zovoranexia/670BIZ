'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { MailPlus, MoreHorizontal } from 'lucide-react';
import { z } from 'zod';
import { DataTable, FormSheet, PageHeader, StatusBadge, useCan, useConfirm, useList, useListState, useResource, useToast, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Initials, fieldErrors, useRoleLabel, useSettingsError, useSettingsMutation } from './settings-ui';

interface RoleRef {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
}
interface Member {
  id: string;
  userId: string;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  role: RoleRef;
  user: { id: string; email: string; name: string; status: string; lastLoginAt: string | null };
  invitedAt: string | null;
  joinedAt: string | null;
  createdAt: string;
}
export interface RoleOption extends RoleRef {
  assignable: boolean;
  description: string | null;
}

const STATUSES = ['ACTIVE', 'INVITED', 'SUSPENDED'] as const;

export function MembersView() {
  const t = useTranslations('bo.settings.members');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const toast = useToast();
  const roleLabel = useRoleLabel();
  const { data: me } = useSession();
  const canInvite = useCan('user:invite');
  const canUpdate = useCan('user:update');
  const canDelete = useCan('user:delete');

  const ls = useListState<{ status: string; roleId: string }>({ status: '', roleId: '' });
  const list = useList<Member>('members', '/members', ls.params);
  const roles = useResource<RoleOption[]>('roles', '/roles');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [roleTarget, setRoleTarget] = useState<Member | null>(null);

  const invalidate = ['members'];
  const resend = useSettingsMutation<string>({ resource: invalidate, mutationFn: (id) => api(`/members/${id}/resend-invite`, { method: 'POST' }), successMessage: t('toast.resent') });
  const suspend = useSettingsMutation<string>({ resource: invalidate, mutationFn: (id) => api(`/members/${id}/suspend`, { method: 'POST' }), successMessage: t('toast.suspended') });
  const reactivate = useSettingsMutation<string>({ resource: invalidate, mutationFn: (id) => api(`/members/${id}/reactivate`, { method: 'POST' }), successMessage: t('toast.reactivated') });
  const remove = useSettingsMutation<string>({ resource: invalidate, mutationFn: (id) => api(`/members/${id}`, { method: 'DELETE' }), successMessage: t('toast.removed') });

  const onSuspend = async (m: Member) => {
    if (await confirm({ title: t('confirm.suspendTitle', { name: m.user.name }), body: t('confirm.suspendBody'), confirmLabel: t('actions.suspend'), danger: true })) suspend.run(m.id);
  };
  const onRemove = async (m: Member) => {
    const invited = m.status === 'INVITED';
    if (await confirm({ title: invited ? t('confirm.revokeTitle', { email: m.user.email }) : t('confirm.removeTitle', { name: m.user.name }), body: invited ? t('confirm.revokeBody') : t('confirm.removeBody'), confirmLabel: invited ? t('actions.revoke') : t('actions.remove'), danger: true })) remove.run(m.id);
  };

  const columns: Column<Member>[] = [
    {
      key: 'member',
      header: t('columns.member'),
      cell: (m) => (
        <div className="flex min-w-0 items-center gap-3">
          <Initials name={m.user.name} />
          <div className="min-w-0">
            <p className="truncate font-semibold">
              {m.user.name}
              {m.userId === me?.id ? <Badge tone="brand" className="ml-2 align-middle">{t('you')}</Badge> : null}
            </p>
            <p className="truncate text-xs text-muted-foreground">{m.user.email}</p>
          </div>
        </div>
      ),
    },
    { key: 'role', header: t('columns.role'), cell: (m) => <Badge tone={m.role.key === 'OWNER' ? 'accent' : 'neutral'}>{roleLabel(m.role)}</Badge> },
    { key: 'status', header: tc('fields.status'), cell: (m) => <StatusBadge status={m.status} label={t(`status.${m.status}` as 'status.ACTIVE')} /> },
    { key: 'lastLogin', header: t('columns.lastLogin'), hideBelow: 'md', cell: (m) => <span className="text-muted-foreground">{m.user.lastLoginAt ? formatDateTime(m.user.lastLoginAt, locale) : t('never')}</span> },
    { key: 'joined', header: t('columns.joined'), hideBelow: 'lg', cell: (m) => <span className="text-muted-foreground">{m.joinedAt ? formatDate(m.joinedAt, locale) : m.invitedAt ? t('invitedOn', { date: formatDate(m.invitedAt, locale) }) : '-'}</span> },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (m) => {
        const self = m.userId === me?.id;
        const items = [
          m.status === 'INVITED' && canInvite ? { k: 'resend', label: t('actions.resend'), run: () => resend.run(m.id) } : null,
          canUpdate && !self ? { k: 'role', label: t('actions.changeRole'), run: () => setRoleTarget(m) } : null,
          m.status === 'ACTIVE' && canUpdate && !self ? { k: 'suspend', label: t('actions.suspend'), run: () => void onSuspend(m) } : null,
          m.status === 'SUSPENDED' && canUpdate ? { k: 'reactivate', label: t('actions.reactivate'), run: () => reactivate.run(m.id) } : null,
        ].filter((x): x is { k: string; label: string; run: () => void } => !!x);
        const canRemove = canDelete && !self;
        if (!items.length && !canRemove) return <span className="text-xs text-muted-foreground">{self ? t('selfNote') : ''}</span>;
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={t('rowActions', { name: m.user.name })} onClick={(e) => e.stopPropagation()}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {items.map((i) => (
                <DropdownMenuItem key={i.k} onSelect={i.run}>{i.label}</DropdownMenuItem>
              ))}
              {canRemove ? (
                <>
                  {items.length ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem className="text-danger" onSelect={() => void onRemove(m)}>{m.status === 'INVITED' ? t('actions.revoke') : t('actions.remove')}</DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canInvite ? (
            <Button size="sm" onClick={() => setInviteOpen(true)}>
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              {t('invite.button')}
            </Button>
          ) : null
        }
      />
      <DataTable
        caption={t('title')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(m) => m.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty.title')}
        emptyBody={t('empty.body')}
        toolbar={
          <>
            <Select aria-label={t('filters.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{t('filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{t(`status.${s}` as 'status.ACTIVE')}</option>
              ))}
            </Select>
            <Select aria-label={t('filters.role')} value={ls.filters.roleId} onChange={(e) => ls.setFilters({ roleId: e.target.value })} className="h-9 w-auto min-w-[9rem]">
              <option value="">{t('filters.allRoles')}</option>
              {(roles.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>{roleLabel(r)}</option>
              ))}
            </Select>
          </>
        }
      />
      <InviteSheet open={inviteOpen} onOpenChange={setInviteOpen} roles={roles.data ?? []} onDone={() => toast.success(t('toast.invited'))} />
      <ChangeRoleSheet member={roleTarget} onClose={() => setRoleTarget(null)} roles={roles.data ?? []} />
    </div>
  );
}

function RoleSelect({ id, roles, value, onChange, ariaProps }: { id: string; roles: RoleOption[]; value: string; onChange: (v: string) => void; ariaProps: { 'aria-invalid'?: boolean; 'aria-describedby'?: string } }) {
  const t = useTranslations('bo.settings.members');
  const roleLabel = useRoleLabel();
  return (
    <Select {...ariaProps} id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="" disabled>{t('invite.selectRole')}</option>
      {roles.map((r) => (
        <option key={r.id} value={r.id} disabled={!r.assignable}>
          {roleLabel(r)}
          {!r.assignable ? ` (${t('invite.notAssignable')})` : ''}
        </option>
      ))}
    </Select>
  );
}

function InviteSheet({ open, onOpenChange, roles, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; roles: RoleOption[]; onDone: () => void }) {
  const t = useTranslations('bo.settings.members');
  const tc = useTranslations('bo.common');
  const errorMessage = useSettingsError();
  const [formError, setFormError] = useState<string | null>(null);
  const roleLabel = useRoleLabel();
  const schema = useMemo(
    () =>
      z.object({
        email: z.string().trim().min(1, tc('errors.required')).email(t('invite.invalidEmail')).max(200),
        name: z.string().trim().max(120).refine((v) => !v || v.length >= 2, t('invite.nameShort')),
        roleId: z.string().min(1, tc('errors.required')),
      }),
    [t, tc],
  );
  type V = z.infer<typeof schema>;
  const { register, handleSubmit, setValue, watch, reset, setError, formState: { errors } } = useForm<V>({ resolver: zodResolver(schema), defaultValues: { email: '', name: '', roleId: '' } });
  const roleId = watch('roleId');
  const selected = roles.find((r) => r.id === roleId);

  const invite = useSettingsMutation<V>({
    resource: ['members', 'roles'],
    mutationFn: (v) => api('/members/invite', { method: 'POST', body: { email: v.email, roleId: v.roleId, ...(v.name ? { name: v.name } : {}) } }),
  });
  const close = (o: boolean) => {
    if (!o) {
      reset();
      setFormError(null);
    }
    onOpenChange(o);
  };
  const submit = handleSubmit((v) => {
    setFormError(null);
    invite.run(v, {
      onSuccess: () => {
        close(false);
        onDone();
      },
      onError: (e) => {
        const fe = fieldErrors(e);
        for (const [k, msg] of Object.entries(fe)) if (k in v) setError(k as keyof V, { message: msg });
        setFormError(errorMessage(e));
      },
    });
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={close}
      title={t('invite.title')}
      description={t('invite.description')}
      footer={
        <>
          <Button variant="outline" size="sm" type="button" onClick={() => close(false)}>{tc('actions.cancel')}</Button>
          <Button size="sm" type="submit" form="invite-form" disabled={invite.isPending}>{invite.isPending ? t('invite.sending') : t('invite.submit')}</Button>
        </>
      }
    >
      <form id="invite-form" onSubmit={submit} noValidate className="grid gap-4">
        {formError ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">{formError}</p> : null}
        <Field id="inv-email" label={tc('fields.email')} required error={errors.email?.message}>{(a) => <Input {...a} type="email" autoComplete="off" {...register('email')} />}</Field>
        <Field id="inv-name" label={t('invite.name')} optionalText={t('invite.optional')} error={errors.name?.message} hint={t('invite.nameHint')}>{(a) => <Input {...a} autoComplete="off" {...register('name')} />}</Field>
        <Field id="inv-role" label={t('invite.role')} required error={errors.roleId?.message} hint={selected ? undefined : t('invite.roleHint')}>
          {(a) => <RoleSelect id="inv-role" roles={roles} value={roleId} onChange={(v) => setValue('roleId', v, { shouldValidate: true })} ariaProps={{ 'aria-invalid': a['aria-invalid'], 'aria-describedby': a['aria-describedby'] }} />}
        </Field>
        {selected?.description ? <p className="text-xs text-muted-foreground">{roleLabel(selected)}: {selected.description}</p> : null}
      </form>
    </FormSheet>
  );
}

function ChangeRoleSheet({ member, onClose, roles }: { member: Member | null; onClose: () => void; roles: RoleOption[] }) {
  const t = useTranslations('bo.settings.members');
  const tc = useTranslations('bo.common');
  const [roleId, setRoleId] = useState('');
  const [seed, setSeed] = useState<string | null>(null);
  if (member && seed !== member.id) {
    setSeed(member.id);
    setRoleId(member.role.id);
  }
  if (!member && seed !== null) setSeed(null);
  const change = useSettingsMutation<{ id: string; roleId: string }>({
    resource: ['members', 'roles'],
    mutationFn: (v) => api(`/members/${v.id}/role`, { method: 'PATCH', body: { roleId: v.roleId } }),
    successMessage: t('toast.roleChanged'),
  });
  return (
    <FormSheet
      open={!!member}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t('changeRole.title', { name: member?.user.name ?? '' })}
      description={t('changeRole.description')}
      footer={
        <>
          <Button variant="outline" size="sm" type="button" onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button size="sm" type="submit" form="role-form" disabled={change.isPending || !member || roleId === member.role.id}>{tc('actions.save')}</Button>
        </>
      }
    >
      <form
        id="role-form"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (member) change.run({ id: member.id, roleId }, { onSuccess: onClose });
        }}
      >
        <Field id="chg-role" label={t('invite.role')}>{(a) => <RoleSelect id="chg-role" roles={roles} value={roleId} onChange={setRoleId} ariaProps={{ 'aria-invalid': a['aria-invalid'], 'aria-describedby': a['aria-describedby'] }} />}</Field>
      </form>
    </FormSheet>
  );
}
