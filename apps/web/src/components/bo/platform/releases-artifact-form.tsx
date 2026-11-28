'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { FormSheet } from '@/components/bo';
import { applyApiFieldErrors, INT_RE, isSafeStorageKey, SHA256_RE, useCodedMutation } from './platform2-ui';

const KINDS = ['SOURCE_ARCHIVE', 'DOCKER_BUNDLE', 'MIGRATION_SCRIPTS', 'DOCUMENTATION'] as const;
interface Values {
  kind: (typeof KINDS)[number];
  filename: string;
  storageKey: string;
  sizeBytes: string;
  sha256: string;
}
const blank: Values = { kind: 'SOURCE_ARCHIVE', filename: '', storageKey: '', sizeBytes: '', sha256: '' };

/**
 * Registers a file reference. The API stores metadata only (there is no upload endpoint): the file must already exist
 * under the releases storage root at `storageKey`, and customers can download it only if it does.
 */
export function ArtifactFormSheet({ open, onOpenChange, releaseId }: { open: boolean; onOpenChange: (o: boolean) => void; releaseId: string }) {
  const t = useTranslations('bo.platform.releases');
  const tc = useTranslations('bo.common');

  const schema = useMemo(
    () =>
      z.object({
        kind: z.enum(KINDS),
        filename: z.string().trim().min(1, tc('errors.required')).max(200, t('artifactForm.errors.filename')).regex(/^[^\r\n"\\/]+$/, t('artifactForm.errors.filename')),
        storageKey: z.string().trim().refine(isSafeStorageKey, t('artifactForm.errors.storageKey')),
        sizeBytes: z.string().trim().refine((v) => INT_RE.test(v) && Number.isSafeInteger(Number(v)), t('artifactForm.errors.size')),
        sha256: z.string().trim().refine((v) => SHA256_RE.test(v), t('artifactForm.errors.sha256')),
      }),
    [t, tc],
  );
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: blank });
  useEffect(() => {
    if (open) form.reset(blank);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const add = useCodedMutation<Values>({
    resource: 'platform-releases',
    quiet: true,
    codes: { INVALID_STORAGE_PATH: t('errors.INVALID_STORAGE_PATH') },
    successMessage: t('toast.artifactAdded'),
    mutationFn: (v) => api(`/licensing/releases/${releaseId}/artifacts`, { method: 'POST', body: { kind: v.kind, filename: v.filename.trim(), storageKey: v.storageKey.trim(), sizeBytes: Number(v.sizeBytes), sha256: v.sha256.trim().toLowerCase() } }),
    onSuccess: () => onOpenChange(false),
  });
  const submit = form.handleSubmit((v) => add.mutate(v, { onError: (e) => void applyApiFieldErrors(e, form.setError, ['kind', 'filename', 'storageKey', 'sizeBytes', 'sha256']) }));
  const err = form.formState.errors;

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('artifactForm.title')}
      description={t('artifactForm.description')}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="artifact-form" size="sm" disabled={add.isPending}>
            {tc('actions.add')}
          </Button>
        </>
      }
    >
      <form id="artifact-form" onSubmit={submit} noValidate className="space-y-4">
        <p className="rounded-lg border border-info/30 bg-info-soft px-3 py-2 text-xs text-info">{t('artifactForm.note')}</p>
        <Field id="art-kind" label={t('artifactForm.kind')} error={err.kind?.message}>
          {(a) => (
            <Select {...a} {...form.register('kind')}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`artifactKind.${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="art-filename" label={t('artifactForm.filename')} required error={err.filename?.message}>
          {(a) => <Input {...a} {...form.register('filename')} autoComplete="off" placeholder="670biz-1.4.0.tar.gz" />}
        </Field>
        <Field id="art-key" label={t('artifactForm.storageKey')} hint={t('artifactForm.storageKeyHint')} required error={err.storageKey?.message}>
          {(a) => <Input {...a} {...form.register('storageKey')} autoComplete="off" placeholder="1.4.0/670biz-1.4.0.tar.gz" className="font-mono text-xs" />}
        </Field>
        <Field id="art-size" label={t('artifactForm.size')} hint={t('artifactForm.sizeHint')} required error={err.sizeBytes?.message}>
          {(a) => <Input {...a} {...form.register('sizeBytes')} inputMode="numeric" autoComplete="off" />}
        </Field>
        <Field id="art-sha" label={t('artifactForm.sha256')} hint={t('artifactForm.sha256Hint')} required error={err.sha256?.message}>
          {(a) => <Input {...a} {...form.register('sha256')} autoComplete="off" spellCheck={false} className="font-mono text-xs" />}
        </Field>
      </form>
    </FormSheet>
  );
}
