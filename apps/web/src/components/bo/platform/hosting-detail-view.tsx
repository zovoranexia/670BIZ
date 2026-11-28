'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, DatabaseBackup, Pencil, Plus, Server } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, useCan, useConfirm, useResource } from '@/components/bo';
import { BackupFormSheet, InstanceFormSheet, SubscriptionFormSheet, type HostingSub } from './hosting-forms';
import { DetailRow, humanSize, PercentBar, toneFor, useCodedMutation } from './platform2-ui';

export function HostingDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.platform.hosting');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('hosting:manage');
  const q = useResource<HostingSub>('platform-hosting', `/licensing/hosting/${id}`);
  const [editSub, setEditSub] = useState(false);
  const [editInstance, setEditInstance] = useState(false);
  const [addBackup, setAddBackup] = useState(false);

  const setStatus = useCodedMutation<'ACTIVE' | 'SUSPENDED'>({
    resource: 'platform-hosting',
    successMessage: (_r, s) => (s === 'SUSPENDED' ? t('toast.suspended') : t('toast.resumed')),
    mutationFn: (status) => api(`/licensing/hosting/${id}`, { method: 'PATCH', body: { status } }),
  });

  const back = (
    <Link href="/app/platform/hosting" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('detail.back')}
    </Link>
  );

  if (q.isLoading) {
    return (
      <>
        {back}
        <Skeleton className="mb-4 h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </>
    );
  }
  if (q.isError || !q.data) {
    return (
      <>
        {back}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }

  const s = q.data;
  const inst = s.instance;
  const canSuspend = s.status === 'ACTIVE' || s.status === 'PAST_DUE';
  const canResume = s.status === 'SUSPENDED';

  const onSuspend = async () => {
    if (await confirm({ title: t('confirm.suspendTitle', { number: s.number }), body: t('confirm.suspendBody'), confirmLabel: t('actions.suspend') })) setStatus.mutate('SUSPENDED');
  };
  const onResume = async () => {
    if (await confirm({ title: t('confirm.resumeTitle', { number: s.number }), body: t('confirm.resumeBody'), confirmLabel: t('actions.resume') })) setStatus.mutate('ACTIVE');
  };

  return (
    <>
      {back}
      <PageHeader
        title={`${s.number} - ${s.contact.name}`}
        subtitle={s.plan.name}
        actions={
          canManage ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setEditSub(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
              {canSuspend ? (
                <Button variant="outline" size="sm" onClick={() => void onSuspend()} disabled={setStatus.isPending}>
                  {t('actions.suspend')}
                </Button>
              ) : null}
              {canResume ? (
                <Button size="sm" onClick={() => void onResume()} disabled={setStatus.isPending}>
                  {t('actions.resume')}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-base">{t('detail.subscription')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <dl className="divide-y divide-border">
              <DetailRow label={t('columns.status')}>
                <StatusBadge status={s.status} label={t(`status.${s.status}`)} tone={toneFor(s.status)} />
              </DetailRow>
              <DetailRow label={t('columns.customer')}>
                {s.contact.name}
                {s.contact.email ? <span className="block text-xs text-muted-foreground">{s.contact.email}</span> : null}
              </DetailRow>
              <DetailRow label={t('columns.plan')}>{s.plan.name}</DetailRow>
              <DetailRow label={t('detail.billing')}>
                <span className="tabular">
                  {formatMoney(s.amount, s.currencyCode)} / {t(`interval.${s.billingInterval}`)}
                </span>
              </DetailRow>
              <DetailRow label={t('detail.period')}>
                <span className="tabular">
                  {formatDate(s.currentPeriodStart, locale)} - {formatDate(s.currentPeriodEnd, locale)}
                </span>
              </DetailRow>
              <DetailRow label={t('detail.renewal')}>
                {s.cancelAtPeriodEnd ? (
                  <span className="text-warning">{t('detail.endsAtPeriod', { date: formatDate(s.currentPeriodEnd, locale) })}</span>
                ) : s.status === 'CANCELLED' ? (
                  '-'
                ) : (
                  t('detail.renewsOn', { date: formatDate(s.currentPeriodEnd, locale) })
                )}
              </DetailRow>
              {s.recurringInvoice?.nextRunDate ? <DetailRow label={t('detail.nextInvoice')}>{formatDate(s.recurringInvoice.nextRunDate, locale)}</DetailRow> : null}
              <DetailRow label={t('form.slaTier')}>{s.slaTier ?? '-'}</DetailRow>
              <DetailRow label={t('form.customDomain')}>{s.customDomain ?? '-'}</DetailRow>
              {s.order ? (
                <DetailRow label={t('detail.order')}>
                  <Link href={`/app/platform/orders/${s.order.id}`} className="font-semibold text-brand-primary hover:underline">
                    {s.order.number}
                  </Link>
                </DetailRow>
              ) : null}
              {s.cancelledAt ? <DetailRow label={t('detail.cancelledAt')}>{formatDateTime(s.cancelledAt, locale)}</DetailRow> : null}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between gap-3 p-4 pb-2">
            <CardTitle className="text-base">{t('detail.instance')}</CardTitle>
            {canManage && inst ? (
              <Button variant="outline" size="sm" onClick={() => setEditInstance(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {t('detail.editInstance')}
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="p-4 pt-0">
            {!inst ? (
              <EmptyState
                title={t('detail.noInstance')}
                action={
                  canManage ? (
                    <Button size="sm" onClick={() => setEditInstance(true)}>
                      <Server className="h-4 w-4" aria-hidden="true" />
                      {t('detail.createInstance')}
                    </Button>
                  ) : undefined
                }
              >
                {t('detail.noInstanceBody')}
              </EmptyState>
            ) : (
              <>
                <dl className="divide-y divide-border">
                  <DetailRow label={t('instanceForm.name')}>
                    {inst.name} <StatusBadge status={inst.status} label={t(`instanceStatus.${inst.status}`)} tone={toneFor(inst.status)} />
                  </DetailRow>
                  <DetailRow label={t('instanceForm.domain')}>{inst.domain ?? '-'}</DetailRow>
                  <DetailRow label={t('detail.location')}>{[inst.provider, inst.region, inst.ipAddress].filter(Boolean).join(' / ') || '-'}</DetailRow>
                  <DetailRow label={t('instanceForm.appVersion')}>{inst.appVersion ?? '-'}</DetailRow>
                  <DetailRow label={t('instanceForm.lastHealthCheck')}>{inst.lastHealthCheckAt ? formatDateTime(inst.lastHealthCheckAt, locale) : '-'}</DetailRow>
                  <DetailRow label={t('instanceForm.sslExpires')}>{inst.sslExpiresAt ? formatDate(inst.sslExpiresAt, locale) : '-'}</DetailRow>
                  <DetailRow label={t('detail.lastBackup')}>{inst.lastBackupAt ? formatDateTime(inst.lastBackupAt, locale) : '-'}</DetailRow>
                  {inst.notes ? <DetailRow label={t('instanceForm.notes')}><span className="whitespace-pre-wrap">{inst.notes}</span></DetailRow> : null}
                </dl>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <PercentBar label={t('instanceForm.uptime')} value={inst.uptimePercent30d} />
                  <PercentBar label={t('instanceForm.cpu')} value={inst.cpuPercent} />
                  <PercentBar label={t('instanceForm.memory')} value={inst.memoryPercent} />
                  <PercentBar label={t('instanceForm.disk')} value={inst.diskUsagePercent} />
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {inst ? (
        <Card className="mt-4">
          <CardHeader className="flex-row items-center justify-between gap-3 p-4 pb-2">
            <CardTitle className="text-base">{t('detail.backups')}</CardTitle>
            {canManage ? (
              <Button size="sm" onClick={() => setAddBackup(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('detail.recordBackup')}
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="p-4 pt-2">
            {!inst.backups?.length ? (
              <EmptyState title={t('detail.noBackups')}>
                <DatabaseBackup className="mx-auto h-5 w-5" aria-hidden="true" />
                {t('detail.noBackupsBody')}
              </EmptyState>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[34rem] border-collapse text-sm">
                  <caption className="sr-only">{t('detail.backups')}</caption>
                  <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.takenAt')}</th>
                      <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('columns.status')}</th>
                      <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('detail.cols.size')}</th>
                      <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.retention')}</th>
                      <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.note')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {inst.backups.map((b) => (
                      <tr key={b.id}>
                        <td className="tabular px-3 py-2.5">{formatDateTime(b.takenAt, locale)}</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={b.status} label={t(`backupStatus.${b.status}`)} tone={toneFor(b.status)} />
                        </td>
                        <td className="tabular px-3 py-2.5 text-right">{humanSize(b.sizeBytes, locale)}</td>
                        <td className="tabular px-3 py-2.5">{b.retentionUntil ? formatDate(b.retentionUntil, locale) : '-'}</td>
                        <td className="px-3 py-2.5 text-xs text-muted-foreground">{b.error ?? b.storageKey ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      <SubscriptionFormSheet open={editSub} onOpenChange={setEditSub} sub={s} />
      <InstanceFormSheet open={editInstance} onOpenChange={setEditInstance} subscriptionId={s.id} instance={inst} />
      <BackupFormSheet open={addBackup} onOpenChange={setAddBackup} subscriptionId={s.id} />
    </>
  );
}
