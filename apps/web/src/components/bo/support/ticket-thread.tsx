'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bot, Lock, Mail, Send, UserRound } from 'lucide-react';
import { useApiMutation, useCan, useErrorMessage, useList, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Label, Select, Textarea } from '@/components/ui/form';
import { formatDateTime } from '@/lib/format';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useStatusLabel, type TicketDetail, type TicketMessage } from './support-shared';

interface CannedReply {
  id: string;
  title: string;
  shortcut: string | null;
  body: string;
}

// ---------------------------------------------------------------------------------------------- thread

/** One entry of the conversation. Public replies, customer messages, internal notes and system events look different (text label + style, never colour alone). */
export function MessageItem({ m }: { m: TicketMessage }) {
  const t = useTranslations('bo.support');
  const locale = useLocale();
  const statusLabel = useStatusLabel();

  if (m.authorType === 'SYSTEM') {
    const e = m.event;
    let text: string | null = null;
    if (e?.event === 'status') text = t(e.by === 'customer' ? 'events.statusByCustomer' : 'events.status', { from: statusLabel(e.from), to: statusLabel(e.to) });
    else if (e?.event === 'priority') text = t('events.priority', { from: t(`priority.${e.from}` as 'priority.LOW'), to: t(`priority.${e.to}` as 'priority.LOW') });
    else if (e?.event === 'department') text = t('events.department', { from: e.from ?? t('none'), to: e.to ?? t('none') });
    else if (e?.event === 'assignee') text = e.to ? (e.from ? t('events.reassigned', { from: e.from.name, to: e.to.name }) : t('events.assigned', { to: e.to.name })) : t('events.unassigned', { from: e.from?.name ?? '—' });
    if (!text) return null;
    return (
      <li className="flex items-center justify-center gap-2 py-1 text-xs text-muted-foreground">
        <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{text}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={m.createdAt}>{formatDateTime(m.createdAt, locale)}</time>
      </li>
    );
  }

  const fromCustomer = m.authorType === 'CONTACT';
  const note = m.isInternal;
  const name = m.author?.name ?? (fromCustomer ? t('thread.customer') : t('thread.agent'));
  return (
    <li className={cn('flex', fromCustomer ? 'justify-start' : 'justify-end')}>
      <article
        aria-label={note ? t('thread.internalNote') : fromCustomer ? t('thread.customerMessage') : t('thread.agentReply')}
        className={cn(
          'w-full max-w-[92%] rounded-xl border p-3 shadow-sm sm:max-w-[85%]',
          note ? 'border-dashed border-warning/60 bg-warning-soft' : fromCustomer ? 'border-border bg-surface' : 'border-brand-primary/30 bg-brand-tint',
        )}
      >
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {note ? <Lock className="h-3.5 w-3.5 text-warning" aria-hidden="true" /> : fromCustomer ? <UserRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /> : <Send className="h-3.5 w-3.5 text-brand-primary" aria-hidden="true" />}
          <span className="font-semibold text-foreground">{name}</span>
          <span className={cn('rounded-full px-2 py-0.5 font-semibold', note ? 'bg-warning/15 text-warning' : 'bg-surface-sunken text-muted-foreground')}>
            {note ? t('thread.internalNote') : fromCustomer ? t('thread.customer') : t('thread.agent')}
          </span>
          <span className="text-muted-foreground">{t(`channel.${m.channel}` as 'channel.WEB')}</span>
          <time dateTime={m.createdAt} className="ml-auto text-muted-foreground">
            {formatDateTime(m.createdAt, locale)}
          </time>
        </header>
        {note ? <p className="mb-1.5 text-xs font-medium text-warning">{t('thread.internalHint')}</p> : null}
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body}</p>
        {!note && !fromCustomer && m.emailLogId ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            {t('thread.emailed')}
          </p>
        ) : null}
      </article>
    </li>
  );
}

export function Thread({ messages }: { messages: TicketMessage[] }) {
  const t = useTranslations('bo.support');
  return (
    <section aria-labelledby="thread-title">
      <h2 id="thread-title" className="sr-only">
        {t('thread.title')}
      </h2>
      <ol className="space-y-3">
        {messages.map((m) => (
          <MessageItem key={m.id} m={m} />
        ))}
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- composer

const REPLY_STATUSES = ['PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED'] as const;

export function Composer({ ticket }: { ticket: TicketDetail }) {
  const t = useTranslations('bo.support');
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const statusLabel = useStatusLabel();
  const canReply = useCan('ticket:reply');
  const canUpdate = useCan('ticket:update');
  const canCanned = useCan('canned_reply:read');
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState('');
  const [cannedId, setCannedId] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);

  const canned = useList<CannedReply>('canned', '/support/canned-replies', { pageSize: 100 }, { enabled: canCanned });
  const replies = canned.data?.items ?? [];
  const byShortcut = useMemo(() => new Map(replies.filter((r) => r.shortcut).map((r) => [r.shortcut!.toLowerCase(), r])), [replies]);

  const closed = ticket.status === 'CLOSED';
  const requesterEmail = ticket.requesterEmail ?? ticket.contact?.email ?? null;
  const publicBlocked = mode === 'reply' && closed;

  useEffect(() => {
    if (closed && mode === 'reply') setMode('note');
  }, [closed, mode]);

  const send = useApiMutation<void, { emailed: boolean }>({
    resource: 'tickets',
    silentError: true,
    mutationFn: () => api(`/support/tickets/${ticket.id}/messages`, { method: 'POST', body: { body: body.trim(), isInternal: mode === 'note', ...(status && canUpdate ? { status } : {}) } }),
    onSuccess: (res) => {
      toast.success(mode === 'note' ? t('composer.noteAdded') : res.emailed ? t('composer.replySentEmailed', { email: requesterEmail ?? '' }) : t('composer.replySaved'));
      setBody('');
      setStatus('');
      setCannedId('');
    },
  });
  const submit = () => {
    if (!body.trim() || send.isPending || publicBlocked) return;
    send.mutate(undefined, { onError: (e) => toast.error(errorMessage(e)) });
  };

  const render = useApiMutation<{ id: string }, { body: string; unknown: string[] }>({
    resource: 'canned-render',
    silentError: true,
    mutationFn: (v) => api('/support/canned-replies/render', { method: 'POST', body: { id: v.id, ticketId: ticket.id } }),
  });

  /** Replaces the selection (or appends) with `text` and keeps the caret after it. */
  const insert = (text: string, replaceFrom?: number) => {
    const el = area.current;
    const start = replaceFrom ?? el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + text + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const applyCanned = (id: string) => {
    if (!id) return;
    render.mutate({ id }, { onSuccess: (r) => insert(r.body), onError: (e) => toast.error(errorMessage(e)) });
  };

  /** "/shortcut" + Tab expands the matching canned reply in place. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && canCanned) {
      const el = e.currentTarget;
      const upto = body.slice(0, el.selectionStart);
      const m = /(^|\s)(\/[\w-]+)$/.exec(upto);
      const hit = m ? byShortcut.get(m[2]!.toLowerCase()) : undefined;
      if (m && hit) {
        e.preventDefault();
        const from = upto.length - m[2]!.length;
        render.mutate({ id: hit.id }, {
          onSuccess: (r) => {
            const next = body.slice(0, from) + r.body + body.slice(el.selectionStart);
            setBody(next);
            requestAnimationFrame(() => el.setSelectionRange(from + r.body.length, from + r.body.length));
          },
          onError: (err) => toast.error(errorMessage(err)),
        });
      }
    }
  };

  if (!canReply) return null;

  return (
    <section aria-labelledby="composer-title" className="rounded-xl border border-border bg-surface p-3 shadow-sm">
      <h2 id="composer-title" className="sr-only">
        {t('composer.title')}
      </h2>
      <div role="group" aria-label={t('composer.mode')} className="mb-3 inline-flex rounded-lg border border-border bg-surface-sunken p-0.5">
        {(['reply', 'note'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => setMode(m)}
            className={cn('inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', mode === m ? 'bg-surface text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            {m === 'reply' ? <Send className="h-4 w-4" aria-hidden="true" /> : <Lock className="h-4 w-4" aria-hidden="true" />}
            {m === 'reply' ? t('composer.reply') : t('composer.note')}
          </button>
        ))}
      </div>

      {mode === 'note' ? (
        <p className="mb-2 flex items-start gap-1.5 rounded-lg bg-warning-soft px-3 py-2 text-xs font-medium text-warning">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('composer.noteHint')}
        </p>
      ) : closed ? (
        <p role="status" className="mb-2 rounded-lg bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
          {t('composer.closedHint')}
        </p>
      ) : requesterEmail ? (
        <p className="mb-2 flex items-start gap-1.5 text-xs text-muted-foreground">
          <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('composer.willEmail', { email: requesterEmail })}
        </p>
      ) : (
        <p role="status" className="mb-2 rounded-lg bg-warning-soft px-3 py-2 text-xs font-medium text-warning">
          {t('composer.noEmail')}
        </p>
      )}

      <Label htmlFor="composer-body" className="sr-only">
        {mode === 'note' ? t('composer.note') : t('composer.reply')}
      </Label>
      <Textarea
        id="composer-body"
        ref={area}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={onKeyDown}
        rows={5}
        maxLength={20_000}
        disabled={publicBlocked}
        placeholder={mode === 'note' ? t('composer.notePlaceholder') : t('composer.replyPlaceholder')}
        aria-describedby="composer-keys"
        className={mode === 'note' ? 'border-warning/60 bg-warning-soft/40' : ''}
      />
      <p id="composer-keys" className="mt-1 text-xs text-muted-foreground">
        {canCanned ? t('composer.shortcutHint') : t('composer.sendHint')}
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        {canCanned ? (
          <div className="min-w-[12rem] flex-1 sm:flex-none">
            <Label htmlFor="composer-canned">{t('composer.canned')}</Label>
            <Select
              id="composer-canned"
              value={cannedId}
              onChange={(e) => {
                setCannedId(e.target.value);
                applyCanned(e.target.value);
                setTimeout(() => setCannedId(''), 0);
              }}
              disabled={replies.length === 0 || publicBlocked}
              className="h-9"
            >
              <option value="">{replies.length ? t('composer.cannedPick') : t('composer.cannedNone')}</option>
              {replies.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                  {r.shortcut ? ` (${r.shortcut})` : ''}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {canUpdate ? (
          <div className="min-w-[10rem]">
            <Label htmlFor="composer-status">{t('composer.setStatus')}</Label>
            <Select id="composer-status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-9">
              <option value="">{t('composer.keepStatus')}</option>
              {REPLY_STATUSES.filter((s) => s !== ticket.status).map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <Button type="button" onClick={submit} disabled={!body.trim() || send.isPending || publicBlocked} className="ml-auto">
          {mode === 'note' ? <Lock className="h-4 w-4" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          {mode === 'note' ? t('composer.addNote') : t('composer.sendReply')}
        </Button>
      </div>
    </section>
  );
}
