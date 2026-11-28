'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { FormSheet, boKey, useApiMutation, useCan, useErrorMessage, useList } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { fieldErrors, splitTags, useGroups } from './crm-shared';
import { useStages } from './lead-actions';
import { TEMPLATE_VARIABLES, type Template } from './templates-view';

export interface Audience {
  scope: 'CUSTOMERS' | 'LEADS';
  customerGroupIds?: string[];
  tags?: string[];
  statuses?: ('ACTIVE' | 'INACTIVE' | 'BLOCKED')[];
  leadStageIds?: string[];
}
export interface Campaign {
  id: string;
  name: string;
  channel: 'EMAIL' | 'SMS';
  status: 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'PAUSED' | 'CANCELLED';
  templateId: string | null;
  subject: string | null;
  body: string | null;
  audienceFilter: Audience | null;
  scheduledAt: string | null;
  sentAt: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  unsubscribedCount: number;
  createdAt: string;
  template?: { id: string; name: string } | null;
}
export interface AudiencePreview {
  candidates: number;
  eligible: number;
  excluded: { optedOut: number; noAddress: number; suppressed: number; duplicate: number };
  sample: { kind: 'contact' | 'lead'; id: string; name: string; address: string }[];
}

const STATUSES = ['ACTIVE', 'INACTIVE', 'BLOCKED'] as const;

/** Live count of who would receive the campaign, with the reasons others are excluded. */
export function AudiencePreviewPanel({ channel, audience, enabled }: { channel: 'EMAIL' | 'SMS'; audience: Audience; enabled: boolean }) {
  const t = useTranslations('bo.marketing.audience');
  const message = useErrorMessage();
  const [debounced, setDebounced] = useState(audience);
  const key = JSON.stringify(audience);
  useEffect(() => {
    const h = window.setTimeout(() => setDebounced(audience), 400);
    return () => window.clearTimeout(h);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = useQuery({
    queryKey: boKey('campaigns', 'audience', channel, debounced),
    queryFn: () => api<AudiencePreview>('/marketing/campaigns/audience-preview', { method: 'POST', body: { channel, audience: debounced } }),
    enabled,
    placeholderData: (p) => p,
  });
  return (
    <section aria-live="polite" aria-labelledby="aud-title" className="rounded-xl border border-border bg-surface-sunken p-4">
      <h3 id="aud-title" className="text-sm font-semibold">
        {t('title')}
      </h3>
      {q.isError ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {message(q.error)}
        </p>
      ) : !q.data ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('loading')}</p>
      ) : (
        <div className="mt-2 space-y-2 text-sm">
          <p>
            <span className="tabular font-display text-2xl font-extrabold">{q.data.eligible}</span> <span className="text-muted-foreground">{t('eligible', { total: q.data.candidates })}</span>
          </p>
          {q.data.candidates - q.data.eligible > 0 ? (
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {q.data.excluded.optedOut ? <li>{t('excluded.optedOut', { count: q.data.excluded.optedOut })}</li> : null}
              {q.data.excluded.noAddress ? <li>{t(channel === 'EMAIL' ? 'excluded.noEmail' : 'excluded.noPhone', { count: q.data.excluded.noAddress })}</li> : null}
              {q.data.excluded.suppressed ? <li>{t('excluded.suppressed', { count: q.data.excluded.suppressed })}</li> : null}
              {q.data.excluded.duplicate ? <li>{t('excluded.duplicate', { count: q.data.excluded.duplicate })}</li> : null}
            </ul>
          ) : null}
          {q.data.sample.length ? (
            <p className="text-xs text-muted-foreground">
              {t('sample')}: {q.data.sample.map((s) => s.name).join(', ')}
              {q.data.eligible > q.data.sample.length ? '…' : ''}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function CampaignFormSheet({ open, onOpenChange, campaign, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; campaign?: Campaign | null; onSaved?: (c: Campaign) => void }) {
  const t = useTranslations('bo.marketing');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!campaign;
  const canTemplates = useCan('message_template:read');
  const canLeads = useCan('lead:read');
  const groups = useGroups();
  const { stages } = useStages(canLeads);
  const [serverError, setServerError] = useState<string | null>(null);
  const [aud, setAud] = useState<Audience>({ scope: 'CUSTOMERS', statuses: ['ACTIVE'] });
  const [tagText, setTagText] = useState('');

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, tc('errors.required')).max(150),
        channel: z.enum(['EMAIL', 'SMS']),
        templateId: z.string(),
        subject: z.string().trim().max(300),
        body: z.string().trim().max(20000),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (c?: Campaign | null): Values => ({ name: c?.name ?? '', channel: c?.channel ?? 'EMAIL', templateId: c?.templateId ?? '', subject: c?.subject ?? '', body: c?.body ?? '' });
  const { register, handleSubmit, reset, watch, setValue, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(campaign) });
  useEffect(() => {
    if (open) {
      reset(toValues(campaign));
      const a = campaign?.audienceFilter ?? { scope: 'CUSTOMERS' as const, statuses: ['ACTIVE' as const] };
      setAud(a);
      setTagText((a.tags ?? []).join(', '));
      setServerError(null);
    }
  }, [open, campaign?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const channel = watch('channel');
  const templateId = watch('templateId');
  const body = watch('body');
  const templates = useList<Template>('marketing-templates', '/marketing/templates', { channel, active: 'true', pageSize: 100 }, { enabled: open && canTemplates });

  const audience: Audience = useMemo(() => {
    const tags = splitTags(tagText);
    return {
      scope: aud.scope,
      ...(aud.scope === 'CUSTOMERS' ? { customerGroupIds: aud.customerGroupIds ?? [], statuses: aud.statuses?.length ? aud.statuses : ['ACTIVE' as const] } : { leadStageIds: aud.leadStageIds ?? [] }),
      tags,
    };
  }, [aud, tagText]);

  const save = useApiMutation<Record<string, unknown>, Campaign>({
    resource: 'campaigns',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (b) => (editing ? api<Campaign>(`/marketing/campaigns/${campaign!.id}`, { method: 'PATCH', body: b }) : api<Campaign>('/marketing/campaigns', { method: 'POST', body: b })),
    onSuccess: (c) => {
      onOpenChange(false);
      onSaved?.(c);
    },
  });

  const submit = handleSubmit((v) => {
    setServerError(null);
    const common = { name: v.name, templateId: v.templateId || null, subject: v.channel === 'EMAIL' ? v.subject || null : null, body: v.body || null, audience };
    save.mutate(editing ? common : { ...common, channel: v.channel }, {
      onError: (e) => {
        const fe = fieldErrors(e);
        let handled = false;
        for (const [path, m] of Object.entries(fe)) {
          if (path in v) {
            setError(path as keyof Values, { message: m });
            handled = true;
          }
        }
        if (!handled) setServerError(errorMessage(e));
      },
    });
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;

  const toggle = <K extends 'customerGroupIds' | 'leadStageIds' | 'statuses'>(key: K, value: NonNullable<Audience[K]>[number]) => {
    setAud((cur) => {
      const list = ((cur[key] ?? []) as string[]).slice();
      const i = list.indexOf(value as string);
      if (i >= 0) list.splice(i, 1);
      else list.push(value as string);
      return { ...cur, [key]: list } as Audience;
    });
  };

  const checkbox = 'h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]';
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      width="xl"
      title={editing ? t('campaigns.editTitle') : t('campaigns.createTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="campaign-form" disabled={save.isPending}>
            {t('campaigns.saveDraft')}
          </Button>
        </>
      }
    >
      <form id="campaign-form" onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          {serverError ? (
            <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
              {serverError}
            </p>
          ) : null}
          <Field id="cp-name" label={t('campaigns.columns.name')} required error={err('name')}>
            {(a) => <Input {...a} {...register('name')} />}
          </Field>
          <Field id="cp-channel" label={t('campaigns.columns.channel')} hint={channel === 'SMS' ? t('campaigns.smsUnavailable') : undefined}>
            {(a) => (
              <Select {...a} {...register('channel')} disabled={editing}>
                <option value="EMAIL">{t('channel.EMAIL')}</option>
                <option value="SMS">{t('channel.SMS')}</option>
              </Select>
            )}
          </Field>
          {canTemplates ? (
            <Field id="cp-template" label={t('campaigns.template')} hint={t('campaigns.templateHint')}>
              {(a) => (
                <Select
                  {...a}
                  value={templateId}
                  onChange={(e) => {
                    const tpl = templates.data?.items.find((x) => x.id === e.target.value);
                    setValue('templateId', e.target.value, { shouldDirty: true });
                    if (tpl) {
                      setValue('subject', tpl.subject ?? '', { shouldDirty: true });
                      setValue('body', tpl.body, { shouldDirty: true });
                    }
                  }}
                >
                  <option value="">{t('campaigns.noTemplate')}</option>
                  {(templates.data?.items ?? []).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} ({t(`languages.${x.locale}`)})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          {channel === 'EMAIL' ? (
            <Field id="cp-subject" label={t('templates.subject')} error={err('subject')}>
              {(a) => <Input {...a} {...register('subject')} />}
            </Field>
          ) : null}
          <Field id="cp-body" label={t('templates.body')} hint={t('campaigns.bodyHint', { vars: TEMPLATE_VARIABLES.slice(0, 3).map((v) => `{{${v}}}`).join(' ') })} error={err('body')}>
            {(a) => <Textarea {...a} rows={9} {...register('body')} />}
          </Field>
          {channel === 'EMAIL' && !/\{\{\s*unsubscribe_url\s*\}\}/.test(body) ? <p className="text-xs text-muted-foreground">{t('campaigns.unsubscribeAuto')}</p> : null}
        </div>

        <div className="space-y-4">
          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-semibold">{t('audience.segment')}</legend>
            <Field id="au-scope" label={t('audience.scope')}>
              {(a) => (
                <Select {...a} value={aud.scope} onChange={(e) => setAud({ scope: e.target.value as Audience['scope'], statuses: ['ACTIVE'] })}>
                  <option value="CUSTOMERS">{t('audience.customers')}</option>
                  {canLeads ? <option value="LEADS">{t('audience.leads')}</option> : null}
                </Select>
              )}
            </Field>
            {aud.scope === 'CUSTOMERS' ? (
              <>
                {groups.length ? (
                  <div role="group" aria-labelledby="au-groups">
                    <p id="au-groups" className="mb-1.5 text-sm font-medium">
                      {t('audience.groups')} <span className="text-xs font-normal text-muted-foreground">({t('audience.anyIfNone')})</span>
                    </p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                      {groups.map((g) => (
                        <label key={g.id} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" className={checkbox} checked={aud.customerGroupIds?.includes(g.id) ?? false} onChange={() => toggle('customerGroupIds', g.id)} />
                          {g.name}
                        </label>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div role="group" aria-labelledby="au-status">
                  <p id="au-status" className="mb-1.5 text-sm font-medium">
                    {t('audience.status')}
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {STATUSES.map((s) => (
                      <label key={s} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className={checkbox} checked={aud.statuses?.includes(s) ?? false} onChange={() => toggle('statuses', s)} />
                        {t(`contactStatus.${s}`)}
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div role="group" aria-labelledby="au-stages">
                <p id="au-stages" className="mb-1.5 text-sm font-medium">
                  {t('audience.stages')} <span className="text-xs font-normal text-muted-foreground">({t('audience.anyIfNone')})</span>
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {stages
                    .filter((s) => s.type === 'OPEN')
                    .map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className={checkbox} checked={aud.leadStageIds?.includes(s.id) ?? false} onChange={() => toggle('leadStageIds', s.id)} />
                        {s.name}
                      </label>
                    ))}
                </div>
              </div>
            )}
            <Field id="au-tags" label={t('audience.tags')} hint={t('audience.tagsHint')}>
              {(a) => <Input {...a} value={tagText} onChange={(e) => setTagText(e.target.value)} />}
            </Field>
            <p className="text-xs text-muted-foreground">{t('audience.rules')}</p>
          </fieldset>
          <AudiencePreviewPanel channel={channel} audience={audience} enabled={open} />
        </div>
      </form>
    </FormSheet>
  );
}
