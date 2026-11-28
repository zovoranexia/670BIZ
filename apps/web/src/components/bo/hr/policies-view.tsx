'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, Pencil, Plus, Trash2 } from 'lucide-react';
import { DataTable, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useList, useListState, useResource, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { ConfigFormSheet, KeyVal, nz, str, ymd, type FieldDef, type FormValues } from './hr-shared';

interface Policy {
  id: string;
  title: string;
  category: string | null;
  body: string;
  version: number;
  effectiveDate: string | null;
  requiresAcknowledgement: boolean;
  isPublished: boolean;
  acknowledged: boolean | null;
  acknowledgedAt?: string | null;
  acknowledgedCount?: number;
  headcount?: number;
}
interface AckList {
  version: number;
  acknowledged: number;
  total: number;
  items: { employeeId: string; employeeNo: string; name: string; acknowledged: boolean; acknowledgedAt: string | null }[];
}
interface History {
  current: { version: number; title: string; body: string };
  previous: { at: string; version?: number; title?: string; body?: string }[];
}

export function PoliciesView() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const canManage = useCan('hr_policy:manage');
  const ls = useListState({ published: '' });
  const list = useList<Policy>('hr-policies', '/hr/policies', ls.params);
  const [form, setForm] = useState<Policy | 'new' | null>(null);
  const [view, setView] = useState<string | null>(null);

  const cols: Column<Policy>[] = [
    {
      key: 'title',
      header: t('policies.policyTitle'),
      cell: (p) => (
        <button type="button" className="text-left font-semibold hover:text-brand-primary hover:underline" onClick={() => setView(p.id)}>
          {p.title}
        </button>
      ),
    },
    { key: 'category', header: tc('fields.category'), cell: (p) => p.category ?? '-', hideBelow: 'md' },
    { key: 'version', header: t('policies.version'), cell: (p) => `v${p.version}`, hideBelow: 'sm' },
    {
      key: 'ack',
      header: t('policies.acknowledgement'),
      cell: (p) =>
        !p.requiresAcknowledgement ? (
          <span className="text-muted-foreground">{t('policies.notRequired')}</span>
        ) : canManage && p.acknowledgedCount !== undefined ? (
          <span className="tabular">{t('policies.ackCount', { done: p.acknowledgedCount, total: p.headcount ?? 0 })}</span>
        ) : p.acknowledged ? (
          <Badge tone="success">{t('policies.acknowledged')}</Badge>
        ) : (
          <Badge tone="warning">{t('policies.pending')}</Badge>
        ),
    },
    ...(canManage ? [{ key: 'published', header: t('f.status'), cell: (p: Policy) => <StatusBadge status={p.isPublished ? 'PUBLISHED' : 'DRAFT'} label={p.isPublished ? t('policies.published') : t('status.DRAFT')} /> } as Column<Policy>] : []),
  ];

  return (
    <div>
      <PageHeader title={t('policies.title')} subtitle={t('policies.subtitle')} />
      <DataTable
        caption={t('policies.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(p) => p.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('policies.empty')}
        emptyBody={t('policies.emptyBody')}
        toolbar={
          canManage ? (
            <>
              <Select aria-label={t('f.status')} className="h-9 w-44" value={String(ls.filters.published)} onChange={(e) => ls.setFilters({ published: e.target.value })}>
                <option value="">{t('filters.allStatuses')}</option>
                <option value="true">{t('policies.published')}</option>
                <option value="false">{t('status.DRAFT')}</option>
              </Select>
              <Button size="sm" className="ml-auto" onClick={() => setForm('new')}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('policies.new')}
              </Button>
            </>
          ) : undefined
        }
      />
      <PolicyFormSheet policy={form && form !== 'new' ? form : null} open={form !== null} onOpenChange={(o) => !o && setForm(null)} />
      <PolicySheet id={view} onClose={() => setView(null)} onEdit={(p) => setForm(p)} />
    </div>
  );
}

function PolicyFormSheet({ open, onOpenChange, policy }: { open: boolean; onOpenChange: (o: boolean) => void; policy: Policy | null }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const save = useApiMutation<{ body: Record<string, unknown> }>({
    resource: ['hr-policies'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ body }) => (policy ? api(`/hr/policies/${policy.id}`, { method: 'PATCH', body }) : api('/hr/policies', { method: 'POST', body })),
  });
  const fields: FieldDef[] = [
    { name: 'title', label: t('policies.policyTitle'), required: true, maxLength: 200, wide: true },
    { name: 'category', label: tc('fields.category') },
    { name: 'effectiveDate', label: t('policies.effectiveDate'), type: 'date' },
    { name: 'body', label: t('policies.body'), type: 'textarea', required: true, maxLength: 50000 },
    { name: 'requiresAcknowledgement', label: t('policies.requiresAck'), type: 'checkbox' },
    { name: 'isPublished', label: t('policies.published'), type: 'checkbox', hint: t('policies.publishedHint') },
    ...(policy ? ([{ name: 'newVersion', label: t('policies.newVersion'), type: 'checkbox', hint: t('policies.newVersionHint', { version: policy.version + 1 }) }] as FieldDef[]) : []),
  ];
  const initial: FormValues = {
    title: policy?.title ?? '',
    category: policy?.category ?? '',
    effectiveDate: ymd(policy?.effectiveDate),
    body: policy?.body ?? '',
    requiresAcknowledgement: policy?.requiresAcknowledgement ?? false,
    isPublished: policy?.isPublished ?? false,
    newVersion: false,
  };
  return (
    <ConfigFormSheet
      open={open}
      onOpenChange={onOpenChange}
      formId="policy-form"
      width="lg"
      title={policy ? t('policies.edit') : t('policies.new')}
      fields={fields}
      initial={initial}
      onSubmit={(v) => {
        const body: Record<string, unknown> = { title: str(v.title).trim(), category: nz(v.category), effectiveDate: nz(v.effectiveDate), body: str(v.body).trim(), requiresAcknowledgement: v.requiresAcknowledgement === true, isPublished: v.isPublished === true };
        if (policy && v.newVersion === true) body.newVersion = true;
        return save.mutateAsync({ body });
      }}
    />
  );
}

function PolicySheet({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (p: Policy) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('hr_policy:manage');
  const q = useResource<Policy>('hr-policies', id ? `/hr/policies/${id}` : null);
  const acks = useResource<AckList>('hr-policies', id && canManage ? `/hr/policies/${id}/acknowledgements` : null, ['acks']);
  const hist = useResource<History>('hr-policies', id && canManage ? `/hr/policies/${id}/history` : null, ['history']);
  const ack = useApiMutation<void>({ resource: ['hr-policies'], successMessage: t('policies.acknowledgedToast'), mutationFn: () => api(`/hr/policies/${id}/acknowledge`, { method: 'POST', body: {} }) });
  const remove = useApiMutation<void>({ resource: ['hr-policies'], successMessage: tc('toast.deleted'), mutationFn: () => api(`/hr/policies/${id}`, { method: 'DELETE' }), onSuccess: onClose });
  const p = q.data;

  return (
    <FormSheet
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      width="lg"
      title={p ? p.title : t('policies.title')}
      description={p ? `v${p.version}${p.category ? ` · ${p.category}` : ''}` : undefined}
      footer={
        p ? (
          <>
            {canManage ? (
              <>
                <Button variant="outline" className="text-danger" onClick={async () => (await confirm({ danger: true, body: t('policies.deleteBody', { name: p.title }) })) && remove.mutate()}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.delete')}
                </Button>
                <Button variant="outline" onClick={() => onEdit(p)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.edit')}
                </Button>
              </>
            ) : null}
            {p.requiresAcknowledgement && p.acknowledged === false && p.isPublished ? (
              <Button disabled={ack.isPending} onClick={() => ack.mutate()}>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t('policies.acknowledge')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !p ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <Tabs defaultValue="text">
          <TabsList aria-label={p.title}>
            <TabsTrigger value="text">{t('policies.text')}</TabsTrigger>
            {canManage ? <TabsTrigger value="acks">{t('policies.tracking')}</TabsTrigger> : null}
            {canManage ? <TabsTrigger value="history">{t('policies.history')}</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="text">
            <dl className="mb-3">
              <KeyVal label={t('policies.effectiveDate')}>{p.effectiveDate ? formatDate(p.effectiveDate, locale) : null}</KeyVal>
              {p.requiresAcknowledgement ? (
                <KeyVal label={t('policies.acknowledgement')}>{p.acknowledged ? `${t('policies.acknowledged')}${p.acknowledgedAt ? ` · ${formatDateTime(p.acknowledgedAt, locale)}` : ''}` : p.acknowledged === false ? t('policies.pending') : t('policies.notRequired')}</KeyVal>
              ) : null}
            </dl>
            <div className="whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-sunken p-4 text-sm">{p.body}</div>
          </TabsContent>
          {canManage ? (
            <TabsContent value="acks">
              {!acks.data ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <>
                  <p className="mb-2 text-sm font-semibold" aria-live="polite">
                    {t('policies.ackSummary', { done: acks.data.acknowledged, total: acks.data.total, version: acks.data.version })}
                  </p>
                  <ul className="divide-y divide-border text-sm">
                    {acks.data.items.map((i) => (
                      <li key={i.employeeId} className="flex items-center justify-between gap-2 py-2">
                        <span>{i.name}</span>
                        {i.acknowledged ? <Badge tone="success">{t('policies.acknowledged')}</Badge> : <Badge tone="warning">{t('policies.pending')}</Badge>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </TabsContent>
          ) : null}
          {canManage ? (
            <TabsContent value="history">
              {!hist.data ? (
                <Skeleton className="h-32 w-full" />
              ) : hist.data.previous.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('policies.noHistory')}</p>
              ) : (
                <ul className="space-y-3">
                  {hist.data.previous.map((h, i) => (
                    <li key={i} className="rounded-lg border border-border p-3 text-sm">
                      <p className="mb-1 font-semibold">
                        v{h.version} · {formatDateTime(h.at, locale)}
                      </p>
                      <p className="whitespace-pre-wrap break-words text-muted-foreground">{h.body}</p>
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
          ) : null}
        </Tabs>
      )}
    </FormSheet>
  );
}
