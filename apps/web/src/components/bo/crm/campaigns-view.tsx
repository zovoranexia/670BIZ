'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { CampaignFormSheet, type Campaign } from './campaign-form';

export function CampaignsView() {
  const t = useTranslations('bo.marketing');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const message = useErrorMessage();
  const canCreate = useCan('campaign:create');
  const canDelete = useCan('campaign:delete');
  const ls = useListState({ status: '', channel: '' });
  const list = useList<Campaign>('campaigns', '/marketing/campaigns', ls.params);
  const [formOpen, setFormOpen] = useState(false);

  const remove = useApiMutation<Campaign>({ resource: 'campaigns', silentError: true, successMessage: tc('toast.deleted'), mutationFn: (c) => api(`/marketing/campaigns/${c.id}`, { method: 'DELETE' }) });
  const duplicate = useApiMutation<Campaign, Campaign>({
    resource: 'campaigns',
    successMessage: t('campaigns.duplicated'),
    mutationFn: (c) => api<Campaign>(`/marketing/campaigns/${c.id}/duplicate`, { method: 'POST' }),
    onSuccess: (c) => router.push(`/app/crm/campaigns/${c.id}`),
  });

  const cols: Column<Campaign>[] = [
    { key: 'name', header: t('campaigns.columns.name'), cell: (c) => <RowLink href={`/app/crm/campaigns/${c.id}`}>{c.name}</RowLink> },
    { key: 'channel', header: t('campaigns.columns.channel'), hideBelow: 'sm', cell: (c) => <Badge tone={c.channel === 'EMAIL' ? 'brand' : 'accent'}>{t(`channel.${c.channel}`)}</Badge> },
    { key: 'status', header: tc('fields.status'), cell: (c) => <StatusBadge status={c.status} label={t(`status.${c.status}`)} /> },
    { key: 'recipients', header: t('stats.recipients'), align: 'right', hideBelow: 'md', cell: (c) => <span className="tabular">{c.totalRecipients}</span> },
    { key: 'sent', header: t('stats.sent'), align: 'right', hideBelow: 'md', cell: (c) => <span className="tabular">{c.sentCount}</span> },
    { key: 'failed', header: t('stats.failed'), align: 'right', hideBelow: 'lg', cell: (c) => <span className="tabular">{c.failedCount}</span> },
    { key: 'optouts', header: t('stats.unsubscribed'), align: 'right', hideBelow: 'lg', cell: (c) => <span className="tabular">{c.unsubscribedCount}</span> },
    { key: 'when', header: t('campaigns.columns.when'), hideBelow: 'lg', cell: (c) => (c.sentAt ? formatDateTime(c.sentAt, locale) : c.scheduledAt ? formatDateTime(c.scheduledAt, locale) : '') },
    {
      key: 'actions',
      header: tc('actions.actions'),
      align: 'right',
      cell: (c) => (
        <div className="flex justify-end gap-1">
          {canCreate ? (
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('campaigns.duplicateNamed', { name: c.name })} disabled={duplicate.isPending} onClick={() => duplicate.mutate(c)}>
              <Copy className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          {canDelete && (c.status === 'DRAFT' || c.status === 'CANCELLED') ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-danger"
              aria-label={t('campaigns.deleteNamed', { name: c.name })}
              onClick={async () => {
                if (!(await confirm({ danger: true, body: t('campaigns.deleteBody', { name: c.name }) }))) return;
                remove.mutate(c, { onError: (e) => toast.error(message(e)) });
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('campaigns.title')}
        subtitle={t('campaigns.subtitle')}
        actions={
          canCreate ? (
            <Button size="sm" onClick={() => setFormOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('campaigns.new')}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        caption={t('campaigns.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(c) => c.id}
        rowHref={(c) => `/app/crm/campaigns/${c.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('campaigns.empty')}
        emptyBody={t('campaigns.emptyBody')}
        emptyAction={
          canCreate ? (
            <Button size="sm" onClick={() => setFormOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('campaigns.new')}
            </Button>
          ) : undefined
        }
        toolbar={
          <>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('campaigns.anyStatus')}</option>
              {(['DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'PAUSED', 'CANCELLED'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('campaigns.columns.channel')} value={ls.filters.channel} onChange={(e) => ls.setFilters({ channel: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('templates.anyChannel')}</option>
              <option value="EMAIL">{t('channel.EMAIL')}</option>
              <option value="SMS">{t('channel.SMS')}</option>
            </Select>
          </>
        }
      />
      <CampaignFormSheet open={formOpen} onOpenChange={setFormOpen} onSaved={(c) => router.push(`/app/crm/campaigns/${c.id}`)} />
    </div>
  );
}
