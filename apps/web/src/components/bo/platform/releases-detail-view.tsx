'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, useConfirm, useCan, useResource } from '@/components/bo';
import { ArtifactFormSheet } from './releases-artifact-form';
import { ReleaseFormSheet, type Release, type ReleaseArtifact } from './releases-form';
import { CopyButton, DetailRow, humanSize, toneFor, useCodedMutation } from './platform2-ui';

export function ReleaseDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.platform.releases');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const canManage = useCan('release:manage');
  const q = useResource<Release>('platform-releases', `/licensing/releases/${id}`);
  const [editing, setEditing] = useState(false);
  const [addingFile, setAddingFile] = useState(false);

  const codes = {
    RELEASE_EMPTY: t('errors.RELEASE_EMPTY'),
    RELEASE_IN_USE: t('errors.RELEASE_IN_USE'),
    ARTIFACT_DOWNLOADED: t('errors.ARTIFACT_DOWNLOADED'),
  };
  const publish = useCodedMutation<void>({ resource: 'platform-releases', codes, successMessage: t('toast.published'), mutationFn: () => api(`/licensing/releases/${id}/publish`, { method: 'POST' }) });
  const unpublish = useCodedMutation<void>({ resource: 'platform-releases', codes, successMessage: t('toast.unpublished'), mutationFn: () => api(`/licensing/releases/${id}/unpublish`, { method: 'POST' }) });
  const remove = useCodedMutation<void>({
    resource: 'platform-releases',
    codes,
    successMessage: t('toast.deleted'),
    mutationFn: () => api(`/licensing/releases/${id}`, { method: 'DELETE' }),
    onSuccess: () => router.push('/app/platform/releases'),
  });
  const removeArtifact = useCodedMutation<string>({
    resource: 'platform-releases',
    codes,
    successMessage: t('toast.artifactRemoved'),
    mutationFn: (artifactId) => api(`/licensing/releases/${id}/artifacts/${artifactId}`, { method: 'DELETE' }),
  });

  const back = (
    <Link href="/app/platform/releases" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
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

  const r = q.data;
  const state = r.isPublished ? 'PUBLISHED' : 'DRAFT';
  const downloads = r._count?.downloads ?? r.artifacts.reduce((n, a) => n + a.downloadCount, 0);
  const reqs = Object.entries(r.requirements ?? {});

  const onPublishToggle = async () => {
    if (r.isPublished) {
      if (await confirm({ title: t('detail.unpublishTitle'), body: t('detail.unpublishBody'), confirmLabel: t('detail.unpublish') })) unpublish.mutate();
    } else if (await confirm({ title: t('detail.publishTitle'), body: t('detail.publishBody'), confirmLabel: t('detail.publish') })) publish.mutate();
  };
  const onDelete = async () => {
    if (await confirm({ danger: true, title: t('detail.deleteTitle', { version: r.version }), body: t('detail.deleteBody') })) remove.mutate();
  };
  const onRemoveArtifact = async (a: ReleaseArtifact) => {
    if (await confirm({ danger: true, title: t('detail.removeFileTitle'), body: t('detail.removeFileBody', { name: a.filename }), confirmLabel: tc('actions.remove') })) removeArtifact.mutate(a.id);
  };

  return (
    <>
      {back}
      <PageHeader
        title={`v${r.version}${r.title ? ` - ${r.title}` : ''}`}
        subtitle={t('detail.subtitle')}
        actions={
          canManage ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
              <Button variant={r.isPublished ? 'outline' : 'primary'} size="sm" onClick={() => void onPublishToggle()} disabled={publish.isPending || unpublish.isPending}>
                {r.isPublished ? t('detail.unpublish') : t('detail.publish')}
              </Button>
              <Button variant="danger" size="sm" onClick={() => void onDelete()} disabled={remove.isPending}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            </>
          ) : null
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-base">{t('detail.overview')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <dl className="divide-y divide-border">
              <DetailRow label={t('columns.status')}>
                <StatusBadge status={state} label={t(`status.${state}`)} />
              </DetailRow>
              <DetailRow label={t('columns.channel')}>
                <StatusBadge status={r.channel} label={t(`channel.${r.channel}`)} tone={toneFor(r.channel)} />
              </DetailRow>
              <DetailRow label={t('columns.publishedAt')}>{r.publishedAt ? formatDateTime(r.publishedAt, locale) : '-'}</DetailRow>
              <DetailRow label={t('detail.created')}>{formatDate(r.createdAt, locale)}</DetailRow>
              <DetailRow label={t('columns.downloads')}>
                <span className="tabular">{downloads}</span>
              </DetailRow>
              <DetailRow label={t('form.requirements')}>
                {reqs.length ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {reqs.map(([k, v]) => (
                      <li key={k} className="rounded-md bg-surface-sunken px-2 py-0.5 font-mono text-xs">
                        {k} {v}
                      </li>
                    ))}
                  </ul>
                ) : (
                  '-'
                )}
              </DetailRow>
            </dl>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-base">{t('form.notes')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            {r.releaseNotes ? <pre className="whitespace-pre-wrap break-words font-sans text-sm">{r.releaseNotes}</pre> : <p className="text-sm text-muted-foreground">{t('detail.noNotes')}</p>}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader className="flex-row items-center justify-between gap-3 p-4 pb-2">
          <div>
            <CardTitle className="text-base">{t('detail.files')}</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">{t('detail.filesHint')}</p>
          </div>
          {canManage ? (
            <Button size="sm" onClick={() => setAddingFile(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('detail.addFile')}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="p-4 pt-2">
          {r.artifacts.length === 0 ? (
            <EmptyState title={t('detail.noFiles')}>{t('detail.noFilesBody')}</EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full min-w-[40rem] border-collapse text-sm">
                <caption className="sr-only">{t('detail.files')}</caption>
                <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.kind')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.file')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('detail.cols.size')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('detail.cols.sha256')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('columns.downloads')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                      <span className="sr-only">{tc('actions.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {r.artifacts.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2.5 align-top">{t(`artifactKind.${a.kind}`)}</td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-semibold">{a.filename}</div>
                        <div className="font-mono text-xs text-muted-foreground">{a.storageKey}</div>
                      </td>
                      <td className="tabular px-3 py-2.5 text-right align-top">{humanSize(a.sizeBytes, locale)}</td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex items-center gap-1">
                          <code className="font-mono text-xs" title={a.sha256}>
                            {a.sha256.slice(0, 12)}...{a.sha256.slice(-6)}
                          </code>
                          <CopyButton value={a.sha256} label={t('detail.copySha')} copiedLabel={t('detail.copied')} />
                        </div>
                      </td>
                      <td className="tabular px-3 py-2.5 text-right align-top">{a.downloadCount}</td>
                      <td className="px-3 py-2.5 text-right align-top">
                        {canManage ? (
                          <Button variant="ghost" size="sm" className="h-8 text-danger hover:text-danger" onClick={() => void onRemoveArtifact(a)} disabled={removeArtifact.isPending} aria-label={t('detail.removeFileAria', { name: a.filename })}>
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ReleaseFormSheet open={editing} onOpenChange={setEditing} release={r} />
      <ArtifactFormSheet open={addingFile} onOpenChange={setAddingFile} releaseId={id} />
    </>
  );
}
