'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Send } from 'lucide-react';
import { ErrorState, Skeleton, useApiMutation, useResource, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { Fact, Notice, PortalHeading, TicketStatusBadge, useFormatters, usePriorityLabel } from './portal-ui';
import { PORTAL, usePortalPath, type TicketDetail } from './portal-api';

export function PortalTicketDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.portal.ticket');
  const path = usePortalPath();
  const f = useFormatters();
  const priorityLabel = usePriorityLabel();
  const errorMessage = useErrorMessage();
  const uid = useId();
  const base = `/portal/tickets/${encodeURIComponent(id)}`;
  const q = useResource<TicketDetail>(PORTAL, base);
  const [message, setMessage] = useState('');
  const [touched, setTouched] = useState(false);
  const ticket = q.data;

  const reply = useApiMutation<string, TicketDetail>({
    resource: PORTAL,
    mutationFn: (body) => api<TicketDetail>(`${base}/messages`, { method: 'POST', body: { message: body } }),
    successMessage: t('sent'),
    onSuccess: () => {
      setMessage('');
      setTouched(false);
    },
  });

  const back = (
    <Link href={path('/tickets')} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary underline-offset-4 hover:underline">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('back')}
    </Link>
  );

  if (q.error && !ticket) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  if (!ticket) {
    return (
      <>
        <div className="mb-4">{back}</div>
        <Skeleton className="h-10 w-72" />
        <Skeleton className="mt-6 h-24 w-full" />
        <Skeleton className="mt-3 h-24 w-full" />
      </>
    );
  }

  const closed = ticket.status === 'CLOSED';
  const empty = !message.trim();
  const author = (a: 'AGENT' | 'CONTACT' | 'SYSTEM') => (a === 'CONTACT' ? t('you') : a === 'AGENT' ? t('team') : t('system'));

  return (
    <>
      <PortalHeading back={back} title={ticket.subject} subtitle={t('title', { number: ticket.number })} />

      <section className="grid gap-5 rounded-xl border border-border bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <dl className="contents">
          <Fact label={t('status')}>
            <TicketStatusBadge status={ticket.status} />
          </Fact>
          <Fact label={t('priority')}>{priorityLabel(ticket.priority)}</Fact>
          <Fact label={t('opened')}>{f.dateTime(ticket.createdAt)}</Fact>
          <Fact label={t('updated')}>{f.dateTime(ticket.lastActivityAt)}</Fact>
        </dl>
      </section>

      <section aria-labelledby="conv-heading" className="mt-6">
        <h2 id="conv-heading" className="mb-3 font-display text-lg font-bold">
          {t('conversation')}
        </h2>
        {ticket.messages.length ? (
          <ol className="space-y-3">
            {ticket.messages.map((m) => {
              const mine = m.authorType === 'CONTACT';
              return (
                <li key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                  <article className={cn('w-full max-w-2xl rounded-xl border p-4', mine ? 'border-brand-primary/30 bg-brand-tint' : 'border-border bg-surface')}>
                    <header className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <span className="font-bold">{author(m.authorType)}</span>
                      <time dateTime={m.createdAt} className="text-muted-foreground">
                        {f.dateTime(m.createdAt)}
                      </time>
                    </header>
                    <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
                  </article>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        )}
      </section>

      <section className="mt-6 print:hidden" aria-live="polite">
        {closed ? (
          <Notice tone="info">{t('closedNotice')}</Notice>
        ) : (
          <form
            noValidate
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              if (!empty) reply.mutate(message.trim());
            }}
          >
            {ticket.status === 'RESOLVED' ? <Notice tone="info">{t('resolvedNotice')}</Notice> : null}
            <Field id={`${uid}-reply`} label={t('reply')} error={touched && empty ? t('replyRequired') : undefined}>
              {(aria) => <Textarea {...aria} rows={5} maxLength={10_000} placeholder={t('replyPlaceholder')} value={message} onChange={(e) => setMessage(e.target.value)} />}
            </Field>
            {reply.isError ? <Notice tone="danger">{errorMessage(reply.error)}</Notice> : null}
            <Button type="submit" disabled={reply.isPending}>
              <Send className="h-4 w-4" aria-hidden="true" />
              {reply.isPending ? t('sending') : t('send')}
            </Button>
          </form>
        )}
      </section>
    </>
  );
}
