'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Pencil, RotateCcw, Star, Trash2, X } from 'lucide-react';
import { boKey, ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useToast } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Label, Select } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDateTime, formatMoney } from '@/lib/format';
import { api } from '@/lib/http';
import { useSession } from '@/lib/session';
import { Composer, Thread } from './ticket-thread';
import {
  formatDuration,
  PRIORITIES,
  PriorityBadge,
  TICKET_STATUSES,
  TicketStatusBadge,
  useLookups,
  usePriorityLabel,
  useStatusLabel,
  useTargetView,
  type SlaTarget,
  type TicketDetail,
} from './support-shared';

// ---------------------------------------------------------------------------------------------- small pieces

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/** One SLA clock: due date, state text and the live time left / overdue. */
function TargetRow({ label, target }: { label: string; target: SlaTarget }) {
  const t = useTranslations('bo.support.sla');
  const locale = useLocale();
  const view = useTargetView(target);
  if (view.state === 'none') {
    return (
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">{t('none')}</span>
      </div>
    );
  }
  const tone = view.state === 'breached' ? 'danger' : view.state === 'atRisk' ? 'warning' : view.state === 'met' ? 'success' : view.state === 'paused' ? 'neutral' : 'info';
  const text =
    view.state === 'met'
      ? t('metIn', { time: formatDuration((target.totalMs ?? 0) - (view.ms ?? 0), locale) })
      : view.state === 'breached'
        ? target.stopped
          ? t('answeredLate', { time: formatDuration(view.ms ?? 0, locale) })
          : t('overdueBy', { time: formatDuration(view.ms ?? 0, locale) })
        : view.state === 'paused'
          ? t('pausedWith', { time: formatDuration(view.ms ?? 0, locale) })
          : t('dueIn', { time: formatDuration(view.ms ?? 0, locale) });
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <Badge tone={tone}>{t(`state.${view.state}` as 'state.ok')}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        {target.dueAt ? <time dateTime={target.dueAt}>{formatDateTime(target.dueAt, locale)}</time> : null}
        <span className="mx-1" aria-hidden="true">
          ·
        </span>
        <span>{text}</span>
      </p>
    </div>
  );
}

function Stars({ rating }: { rating: number | null }) {
  const t = useTranslations('bo.support');
  if (!rating) return <span className="text-muted-foreground">{t('csat.none')}</span>;
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={t('csat.rated', { rating })}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} className={`h-4 w-4 ${i < rating ? 'fill-current text-warning' : 'text-border-strong'}`} aria-hidden="true" />
      ))}
      <span className="ml-1 text-xs text-muted-foreground" aria-hidden="true">
        {rating}/5
      </span>
    </span>
  );
}

function TagEditor({ tags, editable, onChange }: { tags: string[]; editable: boolean; onChange: (tags: string[]) => void }) {
  const t = useTranslations('bo.support');
  const [text, setText] = useState('');
  const add = () => {
    const v = text.trim().toLowerCase();
    setText('');
    if (v && !tags.includes(v) && tags.length < 20) onChange([...tags, v]);
  };
  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-1.5" aria-label={t('fields.tags')}>
        {tags.length === 0 ? <li className="text-sm text-muted-foreground">{t('none')}</li> : null}
        {tags.map((tag) => (
          <li key={tag}>
            <Badge tone="brand">
              {tag}
              {editable ? (
                <button type="button" aria-label={t('tags.remove', { tag })} onClick={() => onChange(tags.filter((x) => x !== tag))} className="rounded-full hover:bg-brand-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </Badge>
          </li>
        ))}
      </ul>
      {editable ? (
        <div className="flex gap-2">
          <Input
            aria-label={t('tags.add')}
            placeholder={t('tags.add')}
            value={text}
            maxLength={40}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add();
              }
            }}
            className="h-9"
          />
          <Button type="button" variant="outline" size="sm" onClick={add} disabled={!text.trim()}>
            {t('tags.addButton')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Search-and-pick editor for a related record (invoice, project). */
function LinkEditor<T extends { id: string }>({
  label,
  current,
  href,
  resource,
  path,
  rowLabel,
  editable,
  onPick,
}: {
  label: string;
  current: { id: string; text: string | null } | null;
  href: (id: string) => string;
  resource: string;
  path: string;
  rowLabel: (row: T) => string;
  editable: boolean;
  onPick: (id: string | null) => void;
}) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const results = useList<T>(resource, path, { q: debounced, pageSize: 6 }, { enabled: open });
  const id = `link-${resource}`;
  return (
    <Row label={label}>
      <div className="flex items-center justify-between gap-2">
        {current ? (
          current.text ? (
            <Link href={href(current.id)} className="font-medium text-brand-primary hover:underline">
              {current.text}
            </Link>
          ) : (
            <span className="text-muted-foreground">{t('links.restricted')}</span>
          )
        ) : (
          <span className="text-muted-foreground">{t('none')}</span>
        )}
        {editable ? (
          <span className="flex gap-1">
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={id}>
              {current ? tc('actions.edit') : t('links.link')}
            </Button>
            {current ? (
              <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={t('links.unlink', { label })} onClick={() => onPick(null)}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {open ? (
        <div id={id} className="mt-2 space-y-2 rounded-lg border border-border p-2">
          <Input aria-label={t('links.search', { label })} placeholder={t('links.search', { label })} value={q} onChange={(e) => setQ(e.target.value)} className="h-9" autoFocus />
          <ul className="max-h-48 overflow-auto">
            {results.isLoading ? <li className="px-2 py-1.5 text-xs text-muted-foreground">{tc('table.loading')}</li> : null}
            {results.error ? <li className="px-2 py-1.5 text-xs text-danger">{tc('errors.generic')}</li> : null}
            {!results.isLoading && !results.error && (results.data?.items.length ?? 0) === 0 ? <li className="px-2 py-1.5 text-xs text-muted-foreground">{tc('table.noResults')}</li> : null}
            {(results.data?.items ?? []).map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:outline-none"
                  onClick={() => {
                    onPick(row.id);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  {rowLabel(row)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Row>
  );
}

// ---------------------------------------------------------------------------------------------- screen

export function TicketDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.support');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const statusLabel = useStatusLabel();
  const priorityLabel = usePriorityLabel();
  const { data: me } = useSession();
  const canUpdate = useCan('ticket:update');
  const canAssign = useCan('ticket:assign');
  const canDelete = useCan('ticket:delete');
  const { departments, agents } = useLookups();
  const [editingSubject, setEditingSubject] = useState(false);
  const [subject, setSubject] = useState('');

  const q = useQuery({
    queryKey: boKey('tickets', 'detail', id),
    queryFn: ({ signal }) => api<TicketDetail>(`/support/tickets/${id}`, { signal }),
    refetchInterval: 30_000, // new customer replies show up without a manual reload
  });

  const patch = useApiMutation<Record<string, unknown>, TicketDetail>({
    resource: 'tickets',
    silentError: true,
    mutationFn: (b) => api(`/support/tickets/${id}`, { method: 'PATCH', body: b }),
    successMessage: tc('toast.updated'),
  });
  const assign = useApiMutation<string | null, TicketDetail>({
    resource: 'tickets',
    silentError: true,
    mutationFn: (assigneeId) => api(`/support/tickets/${id}/assign`, { method: 'POST', body: { assigneeId } }),
    successMessage: tc('toast.updated'),
  });
  const remove = useApiMutation<void>({
    resource: 'tickets',
    mutationFn: () => api(`/support/tickets/${id}`, { method: 'DELETE' }),
    successMessage: tc('toast.deleted'),
    onSuccess: () => router.push('/app/support/tickets'),
  });
  const change = (body: Record<string, unknown>) => patch.mutate(body, { onError: (e) => toast.error(errorMessage(e)) });
  const doAssign = (assigneeId: string | null) => assign.mutate(assigneeId, { onError: (e) => toast.error(errorMessage(e)) });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const tk = q.data;
  if (!tk) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-72" />
        <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
          <Skeleton className="h-80 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      </div>
    );
  }

  const final = tk.status === 'RESOLVED' || tk.status === 'CLOSED';
  const requester = tk.contact?.name ?? tk.requesterName ?? tk.requesterEmail ?? '—';
  const linkText = (l: { number?: string; name?: string; code?: string } | null) => (l ? (l.number ?? (l.code && l.name ? `${l.code} · ${l.name}` : (l.name ?? null))) : null);

  return (
    <>
      <div className="mb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/app/support/tickets">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('backToList')}
          </Link>
        </Button>
      </div>

      <PageHeader
        title={`${tk.number} · ${tk.subject}`}
        subtitle={t('detail.subtitle', { requester, created: formatDateTime(tk.createdAt, locale) })}
        actions={
          <>
            <TicketStatusBadge status={tk.status} />
            <PriorityBadge priority={tk.priority} />
            {canUpdate && !final ? (
              <Button size="sm" onClick={() => change({ status: 'RESOLVED' })} disabled={patch.isPending}>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t('actions.resolve')}
              </Button>
            ) : null}
            {canUpdate && final ? (
              <Button size="sm" variant="outline" onClick={() => change({ status: 'OPEN' })} disabled={patch.isPending}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t('actions.reopen')}
              </Button>
            ) : null}
            {canUpdate && tk.status === 'RESOLVED' ? (
              <Button size="sm" variant="outline" onClick={() => change({ status: 'CLOSED' })} disabled={patch.isPending}>
                {t('actions.close')}
              </Button>
            ) : null}
            {canUpdate ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSubject(tk.subject);
                  setEditingSubject(true);
                }}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {t('actions.editSubject')}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true, title: t('actions.deleteTitle'), body: t('actions.deleteBody', { number: tk.number }) })) remove.mutate();
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />

      {editingSubject ? (
        <form
          className="mb-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (subject.trim().length >= 3 && subject.trim() !== tk.subject) change({ subject: subject.trim() });
            setEditingSubject(false);
          }}
        >
          <div className="min-w-[16rem] flex-1">
            <Label htmlFor="tk-subject-edit">{t('form.subject')}</Label>
            <Input id="tk-subject-edit" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} autoFocus />
          </div>
          <Button type="submit" size="sm" disabled={subject.trim().length < 3}>
            {tc('actions.save')}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setEditingSubject(false)}>
            {tc('actions.cancel')}
          </Button>
        </form>
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="space-y-4">
          <Thread messages={tk.messages} />
          <Composer ticket={tk} />
        </div>

        <aside aria-label={t('detail.properties')} className="space-y-4">
          <Card>
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">{t('detail.properties')}</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2">
              <dl className="space-y-4">
                <Row label={t('fields.status')}>
                  {canUpdate ? (
                    <Select aria-label={t('fields.status')} value={tk.status} onChange={(e) => change({ status: e.target.value })} disabled={patch.isPending} className="h-9">
                      {TICKET_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {statusLabel(s)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    statusLabel(tk.status)
                  )}
                </Row>
                <Row label={t('fields.priority')}>
                  {canUpdate ? (
                    <Select aria-label={t('fields.priority')} value={tk.priority} onChange={(e) => change({ priority: e.target.value })} disabled={patch.isPending} className="h-9">
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {priorityLabel(p)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    priorityLabel(tk.priority)
                  )}
                </Row>
                <Row label={t('fields.department')}>
                  {canUpdate ? (
                    <Select aria-label={t('fields.department')} value={tk.department?.id ?? ''} onChange={(e) => change({ departmentId: e.target.value || null })} disabled={patch.isPending} className="h-9">
                      <option value="">{t('none')}</option>
                      {tk.department && !departments.some((d) => d.id === tk.department!.id) ? <option value={tk.department.id}>{tk.department.name}</option> : null}
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    (tk.department?.name ?? t('none'))
                  )}
                </Row>
                <Row label={t('fields.assignee')}>
                  {canAssign ? (
                    <div className="space-y-1.5">
                      <Select aria-label={t('fields.assignee')} value={tk.assignee?.id ?? ''} onChange={(e) => doAssign(e.target.value || null)} disabled={assign.isPending} className="h-9">
                        <option value="">{t('unassigned')}</option>
                        {tk.assignee && !agents.some((a) => a.id === tk.assignee!.id) ? <option value={tk.assignee.id}>{tk.assignee.name}</option> : null}
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                      {me && tk.assignee?.id !== me.id && agents.some((a) => a.id === me.id) ? (
                        <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => doAssign(me.id)} disabled={assign.isPending}>
                          {t('actions.assignToMe')}
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    (tk.assignee?.name ?? t('unassigned'))
                  )}
                </Row>
                <Row label={t('fields.customer')}>
                  {tk.contact ? (
                    <Link href={`/app/crm/contacts/${tk.contact.id}`} className="font-medium text-brand-primary hover:underline">
                      {tk.contact.name}
                    </Link>
                  ) : (
                    (tk.requesterName ?? '—')
                  )}
                  {tk.requesterEmail || tk.contact?.email ? <p className="text-xs text-muted-foreground">{tk.requesterEmail ?? tk.contact?.email}</p> : null}
                </Row>
                <Row label={t('fields.source')}>{t(`source.${tk.source}` as 'source.WEB')}</Row>
                <Row label={t('fields.tags')}>
                  <TagEditor tags={tk.tags} editable={canUpdate} onChange={(tags) => change({ tags })} />
                </Row>
                <Row label={t('fields.csat')}>
                  <Stars rating={tk.satisfactionRating} />
                </Row>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">{t('sla.title')}</CardTitle>
              {tk.slaPolicy ? (
                <p className="text-xs text-muted-foreground">
                  {t('sla.policy', { name: tk.slaPolicy.name })}
                  {tk.slaPolicy.businessHoursOnly ? ` · ${t('sla.businessHours')}` : ''}
                </p>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-4 p-4 pt-2" aria-live="off">
              {tk.sla.paused ? (
                <p role="status" className="rounded-lg bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
                  {t('sla.pausedNote')}
                </p>
              ) : null}
              <TargetRow label={t('sla.firstResponse')} target={tk.sla.firstResponse} />
              <TargetRow label={t('sla.resolution')} target={tk.sla.resolution} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">{t('links.title')}</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2">
              <dl className="space-y-4">
                <LinkEditor<{ id: string; number: string }>
                  label={t('links.invoice')}
                  current={tk.relatedInvoiceId ? { id: tk.relatedInvoiceId, text: tk.links.invoice?.number ?? null } : null}
                  href={(i) => `/app/sales/invoices/${i}`}
                  resource="invoices"
                  path="/sales/invoices"
                  rowLabel={(r) => r.number}
                  editable={canUpdate}
                  onPick={(v) => change({ relatedInvoiceId: v })}
                />
                {tk.links.invoice?.total && tk.links.invoice.currencyCode ? (
                  <p className="-mt-2 text-xs text-muted-foreground">
                    {formatMoney(tk.links.invoice.total, tk.links.invoice.currencyCode)} · {t('links.balance')} {formatMoney(tk.links.invoice.balanceDue ?? '0', tk.links.invoice.currencyCode)}
                  </p>
                ) : null}
                <LinkEditor<{ id: string; code: string; name: string }>
                  label={t('links.project')}
                  current={tk.projectId ? { id: tk.projectId, text: linkText(tk.links.project) } : null}
                  href={(i) => `/app/work/projects/${i}`}
                  resource="projects"
                  path="/work/projects"
                  rowLabel={(r) => `${r.code} · ${r.name}`}
                  editable={canUpdate}
                  onPick={(v) => change({ projectId: v })}
                />
                {tk.relatedSalesOrderId ? <Row label={t('links.salesOrder')}>{tk.links.salesOrder?.number ?? t('links.restricted')}</Row> : null}
                {tk.licenseId ? (
                  <Row label={t('links.license')}>
                    {tk.links.license?.keyTail ? `…${tk.links.license.keyTail}` : t('links.restricted')}
                    {tk.links.license?.status ? <span className="ml-2 text-xs text-muted-foreground">{tk.links.license.status}</span> : null}
                  </Row>
                ) : null}
                {tk.hostingSubscriptionId ? (
                  <Row label={t('links.hosting')}>
                    {tk.links.hosting?.number ?? t('links.restricted')}
                    {tk.links.hosting?.status ? <span className="ml-2 text-xs text-muted-foreground">{tk.links.hosting.status}</span> : null}
                  </Row>
                ) : null}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">{t('timeline.title')}</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2">
              <dl className="space-y-2 text-sm">
                {(
                  [
                    ['created', tk.createdAt],
                    ['firstResponse', tk.firstRespondedAt],
                    ['resolved', tk.resolvedAt],
                    ['closed', tk.closedAt],
                    ['lastActivity', tk.lastActivityAt],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-2">
                    <dt className="text-muted-foreground">{t(`timeline.${k}` as 'timeline.created')}</dt>
                    <dd className="tabular text-right">{v ? <time dateTime={v}>{formatDateTime(v, locale)}</time> : '—'}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
