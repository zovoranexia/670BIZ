'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarClock, Pencil, Trash2, UserCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { ErrorState, PageHeader, Skeleton, StatCard, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, useToast } from '@/components/bo';
import { formatCustomValue, useBaseCurrency, useCustomFields, useFieldLabel, type Lead } from './crm-shared';
import { ConvertSheet, LostSheet, useStages } from './lead-actions';
import { LeadFormSheet } from './lead-form';
import { InteractionTimeline } from './interactions';

/** `interactions` is null when the caller may not read interactions (the timeline list would answer 403). */
type Detail = Lead & { owner: { id: string; name: string; email: string } | null; convertedContact: { id: string; name: string; email: string | null } | null; interactions?: unknown[] | null };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className="grid grid-cols-3 gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function LeadDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const base = useBaseCurrency();
  const defs = useCustomFields('LEAD');
  const fieldLabel = useFieldLabel();
  const canUpdate = useCan('lead:update');
  const canDelete = useCan('lead:delete');
  const canConvert = useCan('lead:convert');
  const { stages } = useStages();
  const [editing, setEditing] = useState(false);
  const [lostOpen, setLostOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const path = `/crm/leads/${id}`;
  const q = useResource<Detail>('leads', path);
  const move = useApiMutation<string>({ resource: ['leads', 'lead-stages'], successMessage: t('detail.stageChanged'), mutationFn: (stageId) => api(`${path}/move`, { method: 'POST', body: { stageId } }) });

  const back = (
    <Link href="/app/crm/leads" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('detail.back')}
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
  const l = q.data;
  const converted = !!l.convertedContactId;
  const overdue = l.nextFollowUpAt && l.status === 'OPEN' && new Date(l.nextFollowUpAt).getTime() < Date.now();

  const remove = async () => {
    if (!(await confirm({ danger: true, title: t('detail.deleteTitle', { name: l.name }), body: t('detail.deleteBody') }))) return;
    setDeleting(true);
    try {
      await api(path, { method: 'DELETE' });
      qc.removeQueries({ queryKey: boKey('leads', 'one', path) });
      void qc.invalidateQueries({ queryKey: ['bo', 'leads'] });
      toast.success(tc('toast.deleted'));
      router.push('/app/crm/leads');
    } catch (e) {
      toast.error(message(e));
      setDeleting(false);
    }
  };

  return (
    <div>
      {back}
      <PageHeader
        title={l.name}
        subtitle={l.company ?? undefined}
        actions={
          <>
            {canConvert && !converted && l.status !== 'LOST' ? (
              <Button size="sm" onClick={() => setConvertOpen(true)}>
                <UserCheck className="h-4 w-4" aria-hidden="true" />
                {t('card.convert')}
              </Button>
            ) : null}
            {canUpdate && !converted && l.status !== 'LOST' ? (
              <Button variant="outline" size="sm" onClick={() => setLostOpen(true)}>
                {t('card.markLost')}
              </Button>
            ) : null}
            {canUpdate ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
            {canDelete && !converted ? (
              <Button variant="outline" size="sm" className="text-danger hover:bg-danger-soft" disabled={deleting} onClick={() => void remove()}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <StatusBadge status={l.status} label={t(`status.${l.status}`)} />
        {l.stage ? <Badge tone="neutral">{l.stage.name}</Badge> : null}
        {l.tags.map((tag) => (
          <Badge key={tag} tone="neutral">
            {tag}
          </Badge>
        ))}
      </div>

      {l.status === 'LOST' && l.lostReason ? (
        <p role="status" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm">
          <strong>{t('detail.lostBecause')}</strong> {l.lostReason}
        </p>
      ) : null}
      {converted && l.convertedContact ? (
        <p role="status" className="mb-4 rounded-lg border border-success/30 bg-success-soft px-3 py-2 text-sm">
          {t('detail.convertedTo')}{' '}
          <Link className="font-semibold underline" href={`/app/crm/contacts/${l.convertedContact.id}`}>
            {l.convertedContact.name}
          </Link>
        </p>
      ) : null}

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <StatCard label={t('fields.expectedValue')} value={l.expectedValue ? formatMoney(l.expectedValue, l.currencyCode ?? base) : t('detail.none')} />
        <StatCard label={t('fields.score')} value={`${l.score}/100`} />
        <StatCard
          label={t('fields.nextFollowUp')}
          value={l.nextFollowUpAt ? formatDate(l.nextFollowUpAt, locale) : t('detail.none')}
          tone={overdue ? 'danger' : 'default'}
          hint={overdue ? t('card.overdue') : undefined}
          icon={CalendarClock}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-1">
          {canUpdate && !converted ? (
            <Card>
              <CardHeader className="p-4 pb-2">
                <CardTitle className="text-base">{t('detail.stage')}</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <label htmlFor="lead-stage" className="sr-only">
                  {t('detail.stage')}
                </label>
                <Select id="lead-stage" value={l.stageId} disabled={move.isPending} onChange={(e) => move.mutate(e.target.value)}>
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.probability}%)
                    </option>
                  ))}
                </Select>
                <p className="mt-2 text-xs text-muted-foreground">{t('detail.stageHint')}</p>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader className="p-4 pb-1">
              <CardTitle className="text-base">{t('detail.info')}</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-1">
              <dl className="divide-y divide-border">
                <Row label={tc('fields.email')}>{l.email ? <a className="text-brand-primary hover:underline" href={`mailto:${l.email}`}>{l.email}</a> : null}</Row>
                <Row label={tc('fields.phone')}>{l.phone}</Row>
                <Row label={t('fields.owner')}>{l.owner?.name}</Row>
                <Row label={t('fields.source')}>{l.source}</Row>
                <Row label={t('fields.expectedCloseDate')}>{l.expectedCloseDate ? formatDate(l.expectedCloseDate, locale) : null}</Row>
                <Row label={t('fields.nextFollowUp')}>{l.nextFollowUpAt ? formatDateTime(l.nextFollowUpAt, locale) : null}</Row>
                <Row label={tc('fields.createdAt')}>{formatDate(l.createdAt, locale)}</Row>
                {defs.map((d) => (
                  <Row key={d.id} label={fieldLabel(d)}>
                    {formatCustomValue(l.customFields?.[d.key], tc('actions.yes'), tc('actions.no'))}
                  </Row>
                ))}
              </dl>
            </CardContent>
          </Card>
        </div>
        {l.interactions !== null ? (
          <div className="lg:col-span-2">
            <h2 className="mb-3 font-display text-base font-bold">{t('detail.timeline')}</h2>
            <InteractionTimeline target={{ leadId: id }} />
          </div>
        ) : null}
      </div>

      <LeadFormSheet open={editing} onOpenChange={setEditing} lead={l} stages={stages} />
      <LostSheet lead={l} open={lostOpen} onOpenChange={setLostOpen} />
      <ConvertSheet lead={l} open={convertOpen} onOpenChange={setConvertOpen} onDone={(r) => router.push(`/app/crm/contacts/${r.contact.id}`)} />
    </div>
  );
}
