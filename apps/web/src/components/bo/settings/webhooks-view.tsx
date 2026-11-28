'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatDate } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useCan, useResource, type Column } from '@/components/bo';
import { asPaged, SecretOnceDialog } from './settings2-ui';
import { DeliveriesTable, endpointState, EndpointFormSheet, type Endpoint } from './webhooks-shared';

export function WebhooksView() {
  const t = useTranslations('bo.settings.webhooks');
  const locale = useLocale();
  const canManage = useCan('webhook:manage');
  const q = useResource<Endpoint[]>('webhooks', '/webhooks');
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

  const columns: Column<Endpoint>[] = [
    {
      key: 'url',
      header: t('columns.url'),
      cell: (e) => (
        <div className="min-w-0 max-w-[22rem]">
          <RowLink href={`/app/settings/webhooks/${e.id}`} className="block truncate">
            {e.url}
          </RowLink>
          {e.description ? <p className="truncate text-xs text-muted-foreground">{e.description}</p> : null}
        </div>
      ),
    },
    { key: 'events', header: t('columns.events'), cell: (e) => (e.events.includes('*') ? t('allEvents') : t('eventsCount', { count: e.events.length })), hideBelow: 'sm' },
    {
      key: 'status',
      header: t('columns.status'),
      cell: (e) => {
        const s = endpointState(e);
        return <StatusBadge status={s} tone={s === 'active' ? 'success' : s === 'autoDisabled' ? 'danger' : 'neutral'} label={t(`status.${s}`)} />;
      },
    },
    { key: 'failures', header: t('columns.failures'), cell: (e) => <span className="tabular">{e.failureCount}</span>, align: 'right', hideBelow: 'md' },
    { key: 'created', header: t('columns.created'), cell: (e) => formatDate(e.createdAt, locale), hideBelow: 'lg' },
  ];

  const addButton = canManage ? (
    <Button onClick={() => setCreating(true)}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('new')}
    </Button>
  ) : null;

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={addButton} />
      <Tabs defaultValue="endpoints">
        <TabsList>
          <TabsTrigger value="endpoints">{t('tabs.endpoints')}</TabsTrigger>
          <TabsTrigger value="deliveries">{t('tabs.deliveries')}</TabsTrigger>
        </TabsList>
        <TabsContent value="endpoints">
          <DataTable
            caption={t('caption')}
            columns={columns}
            data={asPaged(q.data)}
            loading={q.isLoading}
            fetching={q.isFetching}
            error={q.error}
            onRetry={() => void q.refetch()}
            rowKey={(e) => e.id}
            rowHref={(e) => `/app/settings/webhooks/${e.id}`}
            onPage={() => undefined}
            emptyTitle={t('emptyTitle')}
            emptyBody={t('emptyBody')}
            emptyAction={addButton}
          />
        </TabsContent>
        <TabsContent value="deliveries">
          <DeliveriesTable canManage={canManage} />
        </TabsContent>
      </Tabs>

      <EndpointFormSheet open={creating} onOpenChange={setCreating} onSecret={setSecret} />
      <SecretOnceDialog
        secret={secret}
        onDone={() => setSecret(null)}
        labels={{
          title: t('secret.title'),
          body: t('secret.body'),
          warning: t('secret.warning'),
          label: t('secret.label'),
          copy: t('secret.copy'),
          copied: t('secret.copied'),
          copyFailed: t('secret.copyFailed'),
          confirm: t('secret.confirm'),
          done: t('secret.done'),
        }}
      />
    </div>
  );
}
