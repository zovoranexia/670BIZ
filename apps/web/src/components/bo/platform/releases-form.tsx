'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet } from '@/components/bo';
import { applyApiFieldErrors, RowShell, SEMVER_RE, useCodedMutation } from './platform2-ui';

export interface ReleaseArtifact {
  id: string;
  releaseId: string;
  kind: 'SOURCE_ARCHIVE' | 'DOCKER_BUNDLE' | 'MIGRATION_SCRIPTS' | 'DOCUMENTATION';
  filename: string;
  storageKey: string;
  sizeBytes: number;
  sha256: string;
  downloadCount: number;
}
export interface Release {
  id: string;
  version: string;
  channel: 'STABLE' | 'BETA';
  title: string | null;
  releaseNotes: string | null;
  requirements: Record<string, string> | null;
  isPublished: boolean;
  publishedAt: string | null;
  createdAt: string;
  artifacts: ReleaseArtifact[];
  _count?: { downloads: number };
}

interface Values {
  version: string;
  channel: 'STABLE' | 'BETA';
  title: string;
  releaseNotes: string;
  requirements: { key: string; value: string }[];
}

const FIELDS = ['version', 'channel', 'title', 'releaseNotes', 'requirements'] as const;

/** Create / edit sheet for a release. The version is immutable after creation (the API has no way to change it). */
export function ReleaseFormSheet({ open, onOpenChange, release, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; release?: Release | null; onSaved?: (r: Release) => void }) {
  const t = useTranslations('bo.platform.releases');
  const tc = useTranslations('bo.common');
  const editing = !!release;

  const schema = useMemo(
    () =>
      z.object({
        version: z.string().trim().refine((v) => editing || SEMVER_RE.test(v), t('form.errors.version')),
        channel: z.enum(['STABLE', 'BETA']),
        title: z.string().trim().max(200, t('form.errors.titleLong')),
        releaseNotes: z.string().max(50_000, t('form.errors.notesLong')),
        requirements: z.array(
          z.object({
            key: z.string().trim().min(1, t('form.errors.reqKey')).max(60, t('form.errors.reqKey')),
            value: z.string().trim().max(120, t('form.errors.reqValue')),
          }),
        ),
      }),
    [t, editing],
  );

  const blank: Values = { version: '', channel: 'STABLE', title: '', releaseNotes: '', requirements: [] };
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank });
  const reqs = useFieldArray({ control: form.control, name: 'requirements' });

  useEffect(() => {
    if (!open) return;
    form.reset(
      release
        ? {
            version: release.version,
            channel: release.channel,
            title: release.title ?? '',
            releaseNotes: release.releaseNotes ?? '',
            requirements: Object.entries(release.requirements ?? {}).map(([key, value]) => ({ key, value: String(value) })),
          }
        : blank,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, release]);

  const save = useCodedMutation<Values, Release>({
    resource: 'platform-releases',
    quiet: true,
    codes: { RELEASE_VERSION_TAKEN: t('errors.RELEASE_VERSION_TAKEN') },
    successMessage: editing ? t('toast.updated') : t('toast.created'),
    mutationFn: (v) => {
      const requirements = Object.fromEntries(v.requirements.map((r) => [r.key.trim(), r.value.trim()]));
      const body = { channel: v.channel, title: v.title.trim(), releaseNotes: v.releaseNotes, requirements };
      return editing ? api<Release>(`/licensing/releases/${release!.id}`, { method: 'PATCH', body }) : api<Release>('/licensing/releases', { method: 'POST', body: { ...body, version: v.version.trim() } });
    },
    onSuccess: (r) => {
      onOpenChange(false);
      onSaved?.(r);
    },
  });

  const submit = form.handleSubmit((v) =>
    save.mutate(v, {
      onError: (e) => {
        applyApiFieldErrors(e, form.setError, FIELDS);
      },
    }),
  );
  const err = form.formState.errors;
  const reqErr = (i: number, k: 'key' | 'value') => err.requirements?.[i]?.[k]?.message;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? t('form.editTitle', { version: release!.version }) : t('form.createTitle')}
      width="lg"
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="release-form" size="sm" disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="release-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field id="rel-version" label={t('form.version')} hint={editing ? t('form.versionLocked') : t('form.versionHint')} required error={err.version?.message}>
          {(a) => <Input {...a} {...form.register('version')} readOnly={editing} autoComplete="off" placeholder="1.4.0" />}
        </Field>
        <Field id="rel-channel" label={t('form.channel')} error={err.channel?.message}>
          {(a) => (
            <Select {...a} {...form.register('channel')}>
              <option value="STABLE">{t('channel.STABLE')}</option>
              <option value="BETA">{t('channel.BETA')}</option>
            </Select>
          )}
        </Field>
        <Field id="rel-title" label={t('form.title')} optionalText={t('form.optional')} error={err.title?.message} className="sm:col-span-2">
          {(a) => <Input {...a} {...form.register('title')} />}
        </Field>
        <Field id="rel-notes" label={t('form.notes')} hint={t('form.notesHint')} error={err.releaseNotes?.message} className="sm:col-span-2">
          {(a) => <Textarea {...a} {...form.register('releaseNotes')} rows={8} className="font-mono text-xs" />}
        </Field>

        <fieldset className="space-y-2 sm:col-span-2">
          <legend className="text-sm font-medium">{t('form.requirements')}</legend>
          <p className="text-xs text-muted-foreground">{t('form.requirementsHint')}</p>
          {reqs.fields.map((f, i) => (
            <RowShell key={f.id} onRemove={() => reqs.remove(i)} removeLabel={t('form.removeRequirement', { n: i + 1 })}>
              <Field id={`rel-req-k-${i}`} label={t('form.reqKey')} error={reqErr(i, 'key')}>
                {(a) => <Input {...a} {...form.register(`requirements.${i}.key` as const)} placeholder="node" />}
              </Field>
              <Field id={`rel-req-v-${i}`} label={t('form.reqValue')} error={reqErr(i, 'value')}>
                {(a) => <Input {...a} {...form.register(`requirements.${i}.value` as const)} placeholder=">=22" />}
              </Field>
            </RowShell>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => reqs.append({ key: '', value: '' })}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('form.addRequirement')}
          </Button>
        </fieldset>
      </form>
    </FormSheet>
  );
}
