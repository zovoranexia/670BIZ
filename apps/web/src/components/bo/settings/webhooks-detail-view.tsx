'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Pencil, Send, Trash2, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { ErrorState, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Mono, useNotifyError } from './settings2-ui';
import { DeliveriesTable, endpointState, EndpointFormSheet, useEventLabel, type Endpoint } from './webhooks-shared';

export function WebhookDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.settings.webhooks');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const label = useEventLabel();
  const canManage = useCan('webhook:manage');
  const q = useResource<Endpoint>('webhooks', `/webhooks/${id}`);
  const [editing, setEditing] = useState(false);
  const notify = useNotifyError({ ENDPOINT_INACTIVE: t('codes.ENDPOINT_INACTIVE') });

  const test = useApiMutation<void>({ resource: 'webhooks', silentError: true, mutationFn: () => api(`/webhooks/${id}/test`, { method: 'POST' }), successMessage: t('toast.testQueued') });
  const enable = useApiMutation<void>({ resource: 'webhooks', silentError: true, mutationFn: () => api(`/webhooks/${id}`, { method: 'PATCH', body: { isActive: true } }), successMessage: t('toast.enabled') });
  const remove = useApiMutation<void>({
    resource: 'webhooks',
    silentError: true,
    mutationFn: () => api(`/webhooks/${id}`, { method: 'DELETE' }),
    successMessage: tc('toast.deleted'),
    onSuccess: () => router.push('/app/settings/webhooks'),
  });

  const back = (
    <Link href="/app/settings/webhooks" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('detail.back')}
    </Link>
  );

  if (q.isLoading) {
    return (
      <div>
        {back}
        <Skeleton className="mb-4 h-8 w-2/3" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <div>
        {back}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }

  const ep = q.data;
  const state = endpointState(ep);

  const askDelete = async () => {
    if (await confirm({ danger: true, title: t('delete.title'), body: t('delete.body'), confirmLabel: t('delete.action') })) remove.mutate(undefined, { onError: notify });
  };

  return (
    <div>
      {back}
      <PageHeader
        title={ep.url}
        subtitle={ep.description ?? undefined}
        actions={
          canManage ? (
            <>
              <Button variant="outline" size="sm" disabled={state !== 'active' || test.isPending} onClick={() => test.mutate(undefined, { onError: notify })}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {t('detail.sendTest')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {t('detail.edit')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void askDelete()} className="text-danger hover:text-danger" disabled={remove.isPending}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {t('detail.delete')}
              </Button>
            </>
          ) : null
        }
      />

      {state === 'autoDisabled' ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-soft p-4">
          <div className="min-w-0">
            <p className="font-semibold text-danger">{t('detail.autoDisabledTitle')}</p>
            <p className="mt-0.5 text-sm">{t('detail.autoDisabledBody')}</p>
          </div>
          {canManage ? (
            <Button size="sm" onClick={() => enable.mutate(undefined, { onError: notify })} disabled={enable.isPending}>
              <Zap className="h-4 w-4" aria-hidden="true" />
              {t('detail.reEnable')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Card className="mb-6">
        <CardContent className="grid gap-4 p-4 sm:grid-cols-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('columns.status')}</p>
            <div className="mt-1">
              <StatusBadge status={state} tone={state === 'active' ? 'success' : state === 'autoDisabled' ? 'danger' : 'neutral'} label={t(`status.${state}`)} />
            </div>
            {ep.failureCount > 0 ? <p className="mt-1.5 text-xs text-muted-foreground">{t('detail.failures', { count: ep.failureCount })}</p> : null}
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('columns.events')}</p>
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {ep.events.map((ev) => (
                <li key={ev} className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs">
                  {label(ev)}
                  <Mono>{ev}</Mono>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-3">
            {t('detail.signingNote')} · {t('columns.created')}: {formatDateTime(ep.createdAt, locale)}
          </p>
        </CardContent>
      </Card>

      <h2 className="mb-3 font-display text-lg font-bold">{t('detail.deliveries')}</h2>
      <DeliveriesTable endpointId={id} canManage={canManage} />

      <EndpointFormSheet open={editing} onOpenChange={setEditing} endpoint={ep} />
    </div>
  );
}
