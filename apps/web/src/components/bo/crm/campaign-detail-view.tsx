'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Copy, MailCheck, MailX, Pencil, Send, Trash2, UserMinus, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { DataTable, ErrorState, FormSheet, PageHeader, RowLink, Skeleton, StatCard, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useResource, useToast, type Column } from '@/components/bo';
import { AudiencePreviewPanel, CampaignFormSheet, type Audience, type Campaign } from './campaign-form';

type Detail = Campaign & { stats: { total: number; queued: number; sent: number; failed: number; unsubscribed: number } };
interface Recipient {
  id: string;
  email: string | null;
  phone: string | null;
  status: 'PENDING' | 'SENT' | 'DELIVERED' | 'OPENED' | 'CLICKED' | 'FAILED' | 'UNSUBSCRIBED';
  sentAt: string | null;
  error: string | null;
  contact: { id: string; name: string } | null;
  lead: { id: string; name: string } | null;
}

const localNow = (plusMinutes: number) => {
  const d = new Date(Date.now() + plusMinutes * 60_000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function CampaignDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.marketing');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const message = useErrorMessage();
  const canUpdate = useCan('campaign:update');
  const canSend = useCan('campaign:send');
  const canCreate = useCan('campaign:create');
  const canDelete = useCan('campaign:delete');
  const [editOpen, setEditOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const path = `/marketing/campaigns/${id}`;
  const q = useResource<Detail>('campaigns', path);
  const caps = useResource<{ email: boolean; sms: boolean }>('campaigns-capabilities', '/marketing/capabilities');
  const status = q.data?.status;

  // While a campaign is delivering, refresh its numbers and recipient rows.
  useEffect(() => {
    if (status !== 'SENDING') return;
    const h = window.setInterval(() => void qc.invalidateQueries({ queryKey: ['bo', 'campaigns'] }), 5000);
    return () => window.clearInterval(h);
  }, [status, qc]);

  const unschedule = useApiMutation<void>({ resource: 'campaigns', successMessage: t('campaigns.unscheduled'), mutationFn: () => api(`${path}/unschedule`, { method: 'POST' }) });
  const duplicate = useApiMutation<void, Campaign>({
    resource: 'campaigns',
    successMessage: t('campaigns.duplicated'),
    mutationFn: () => api<Campaign>(`${path}/duplicate`, { method: 'POST' }),
    onSuccess: (c) => router.push(`/app/crm/campaigns/${c.id}`),
  });

  const back = (
    <Link href="/app/crm/campaigns" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('campaigns.back')}
    </Link>
  );
  if (q.isError) {
    return (
      <>
        {back}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  if (!q.data) {
    return (
      <div aria-busy="true" aria-label={tc('table.loading')} className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  const c = q.data;
  const draft = c.status === 'DRAFT';
  const smsBlocked = c.channel === 'SMS' && caps.data?.sms === false;
  const audience = (c.audienceFilter ?? { scope: 'CUSTOMERS' }) as Audience;

  const remove = async () => {
    if (!(await confirm({ danger: true, body: t('campaigns.deleteBody', { name: c.name }) }))) return;
    try {
      await api(path, { method: 'DELETE' });
      qc.removeQueries({ queryKey: boKey('campaigns', 'one', path) });
      void qc.invalidateQueries({ queryKey: ['bo', 'campaigns'] });
      toast.success(tc('toast.deleted'));
      router.push('/app/crm/campaigns');
    } catch (e) {
      toast.error(message(e));
    }
  };

  return (
    <div>
      {back}
      <PageHeader
        title={c.name}
        subtitle={c.template ? t('campaigns.usesTemplate', { name: c.template.name }) : undefined}
        actions={
          <>
            {canSend && (draft || c.status === 'SCHEDULED') ? (
              <Button size="sm" disabled={smsBlocked} onClick={() => setSendOpen(true)}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {c.status === 'SCHEDULED' ? t('send.reschedule') : t('send.open')}
              </Button>
            ) : null}
            {canUpdate && c.status === 'SCHEDULED' ? (
              <Button variant="outline" size="sm" disabled={unschedule.isPending} onClick={() => unschedule.mutate()}>
                {t('campaigns.unschedule')}
              </Button>
            ) : null}
            {canUpdate && draft ? (
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
            {canCreate ? (
              <Button variant="outline" size="sm" disabled={duplicate.isPending} onClick={() => duplicate.mutate()}>
                <Copy className="h-4 w-4" aria-hidden="true" />
                {t('campaigns.duplicate')}
              </Button>
            ) : null}
            {canDelete && (draft || c.status === 'CANCELLED') ? (
              <Button variant="outline" size="sm" className="text-danger hover:bg-danger-soft" onClick={() => void remove()}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <StatusBadge status={c.status} label={t(`status.${c.status}`)} />
        <Badge tone={c.channel === 'EMAIL' ? 'brand' : 'accent'}>{t(`channel.${c.channel}`)}</Badge>
        {c.scheduledAt && c.status === 'SCHEDULED' ? <Badge tone="info">{t('campaigns.scheduledFor', { when: formatDateTime(c.scheduledAt, locale) })}</Badge> : null}
        {c.sentAt ? <Badge tone="neutral">{t('campaigns.completedAt', { when: formatDateTime(c.sentAt, locale) })}</Badge> : null}
      </div>

      {smsBlocked ? (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t('campaigns.smsUnavailable')}
        </p>
      ) : null}

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label={t('stats.recipients')} value={String(c.stats.total)} icon={Users} />
        <StatCard label={t('stats.queued')} value={String(c.stats.queued)} hint={c.status === 'SENDING' ? t('stats.deliveringHint') : undefined} />
        <StatCard label={t('stats.sent')} value={String(c.stats.sent)} icon={MailCheck} tone={c.stats.sent > 0 ? 'success' : 'default'} />
        <StatCard label={t('stats.failed')} value={String(c.stats.failed)} icon={MailX} tone={c.stats.failed > 0 ? 'danger' : 'default'} />
        <StatCard label={t('stats.unsubscribed')} value={String(c.stats.unsubscribed)} icon={UserMinus} />
      </div>

      <div className="mb-5 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-base">{t('campaigns.message')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1 text-sm">
            {c.channel === 'EMAIL' ? (
              <p className="mb-2">
                <span className="text-muted-foreground">{t('templates.subject')}: </span>
                <strong>{c.subject || t('campaigns.fromTemplate')}</strong>
              </p>
            ) : null}
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans">{c.body || t('campaigns.fromTemplate')}</pre>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-base">{t('audience.segment')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 p-4 pt-1 text-sm">
            <p>{audience.scope === 'LEADS' ? t('audience.leads') : t('audience.customers')}</p>
            {audience.statuses?.length ? <p className="text-muted-foreground">{t('audience.status')}: {audience.statuses.map((s) => t(`contactStatus.${s}`)).join(', ')}</p> : null}
            {audience.customerGroupIds?.length ? <p className="text-muted-foreground">{t('audience.groups')}: {audience.customerGroupIds.length}</p> : null}
            {audience.leadStageIds?.length ? <p className="text-muted-foreground">{t('audience.stages')}: {audience.leadStageIds.length}</p> : null}
            {audience.tags?.length ? <p className="text-muted-foreground">{t('audience.tags')}: {audience.tags.join(', ')}</p> : null}
            <p className="pt-1 text-xs text-muted-foreground">{t('audience.rules')}</p>
          </CardContent>
        </Card>
      </div>

      {c.stats.total > 0 ? <RecipientsTable campaignId={id} /> : <p className="rounded-xl border border-dashed border-border-strong p-6 text-center text-sm text-muted-foreground">{t('recipients.none')}</p>}

      <CampaignFormSheet open={editOpen} onOpenChange={setEditOpen} campaign={c} />
      <SendSheet campaign={c} open={sendOpen} onOpenChange={setSendOpen} audience={audience} />
    </div>
  );
}

function RecipientsTable({ campaignId }: { campaignId: string }) {
  const t = useTranslations('bo.marketing');
  const locale = useLocale();
  const ls = useListState({ status: '' });
  const list = useList<Recipient>('campaigns', `/marketing/campaigns/${campaignId}/recipients`, ls.params);
  const cols: Column<Recipient>[] = [
    {
      key: 'who',
      header: t('recipients.recipient'),
      cell: (r) => {
        const who = r.contact ? { name: r.contact.name, href: `/app/crm/contacts/${r.contact.id}` } : r.lead ? { name: r.lead.name, href: `/app/crm/leads/${r.lead.id}` } : null;
        return who ? <RowLink href={who.href}>{who.name}</RowLink> : <span>{r.email ?? r.phone}</span>;
      },
    },
    { key: 'address', header: t('recipients.address'), hideBelow: 'sm', cell: (r) => r.email ?? r.phone ?? '' },
    { key: 'status', header: t('recipients.status'), cell: (r) => <StatusBadge status={r.status === 'PENDING' ? 'WAITING' : r.status} label={t(`recipientStatus.${r.status}`)} /> },
    { key: 'sentAt', header: t('recipients.sentAt'), hideBelow: 'md', cell: (r) => (r.sentAt ? formatDateTime(r.sentAt, locale) : '') },
    { key: 'error', header: t('recipients.error'), hideBelow: 'lg', cell: (r) => <span className="text-xs text-danger">{r.error ?? ''}</span> },
  ];
  return (
    <section aria-label={t('recipients.title')}>
      <h2 className="mb-2 font-display text-base font-bold">{t('recipients.title')}</h2>
      <DataTable
        caption={t('recipients.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        toolbar={
          <Select aria-label={t('recipients.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-36">
            <option value="">{t('recipients.anyStatus')}</option>
            {(['PENDING', 'SENT', 'FAILED', 'UNSUBSCRIBED'] as const).map((s) => (
              <option key={s} value={s}>
                {t(`recipientStatus.${s}`)}
              </option>
            ))}
          </Select>
        }
      />
    </section>
  );
}

function SendSheet({ campaign, open, onOpenChange, audience }: { campaign: Campaign; open: boolean; onOpenChange: (o: boolean) => void; audience: Audience }) {
  const t = useTranslations('bo.marketing.send');
  const tc = useTranslations('bo.common');
  const [mode, setMode] = useState<'now' | 'later'>('now');
  const [when, setWhen] = useState('');
  const [whenError, setWhenError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setMode(campaign.scheduledAt ? 'later' : 'now');
      const d = campaign.scheduledAt ? new Date(campaign.scheduledAt) : new Date(Date.now() + 60 * 60_000);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      setWhen(d.toISOString().slice(0, 16));
      setWhenError(null);
    }
  }, [open, campaign.scheduledAt]);

  const send = useApiMutation<{ scheduledAt?: string }>({
    resource: 'campaigns',
    successMessage: (_r, v) => (v.scheduledAt ? t('scheduled') : t('started')),
    mutationFn: (body) => api(`/marketing/campaigns/${campaign.id}/send`, { method: 'POST', body }),
    onSuccess: () => onOpenChange(false),
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="lg"
      title={t('title', { name: campaign.name })}
      description={t('description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button
            disabled={send.isPending}
            onClick={() => {
              if (mode === 'later') {
                const d = new Date(when);
                if (!when || Number.isNaN(d.getTime()) || d.getTime() < Date.now() + 60_000) return setWhenError(t('errors.future'));
                setWhenError(null);
                send.mutate({ scheduledAt: d.toISOString() });
              } else send.mutate({});
            }}
          >
            {mode === 'later' ? t('schedule') : t('sendNow')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <AudiencePreviewPanel channel={campaign.channel} audience={audience} enabled={open} />
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold">{t('when')}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="send-mode" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" checked={mode === 'now'} onChange={() => setMode('now')} />
            {t('now')}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="send-mode" className="h-4 w-4 accent-[rgb(var(--brand-primary))]" checked={mode === 'later'} onChange={() => setMode('later')} />
            {t('later')}
          </label>
          {mode === 'later' ? (
            <Field id="send-when" label={t('dateTime')} error={whenError ?? undefined}>
              {(a) => <Input {...a} type="datetime-local" min={localNow(1)} value={when} onChange={(e) => setWhen(e.target.value)} />}
            </Field>
          ) : null}
        </fieldset>
        <p className="rounded-lg bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">{t('warning')}</p>
      </div>
    </FormSheet>
  );
}
