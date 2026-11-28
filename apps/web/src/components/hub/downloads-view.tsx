'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Download, Lock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { BrandLoader } from '@/components/brand/brand-loader';
import { Link } from '@/i18n/navigation';
import { ApiError } from '@/lib/http';
import { bytesToMb, downloadArtifact, hubApi, noteLines } from '@/lib/hub-api';
import { formatDate } from '@/lib/format';
import { EmptyState, PageHeader, QueryError, Skeleton } from './hub-ui';

type DownloadError = 'expired' | 'noLicense' | 'notFound' | 'generic';
function downloadErrorKind(e: unknown): DownloadError {
  if (!(e instanceof ApiError)) return 'generic';
  if (e.code === 'UPDATES_EXPIRED') return 'expired';
  if (e.code === 'NO_ACTIVE_LICENSE') return 'noLicense';
  if (e.status === 404) return 'notFound';
  return 'generic';
}

export function DownloadsView() {
  const t = useTranslations('hub.downloads');
  const tl = useTranslations('hub.licenses');
  const locale = useLocale();
  const q = useQuery({ queryKey: ['hub', 'releases'], queryFn: hubApi.releases });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<DownloadError | null>(null);

  /** The API streams the file and requires the Authorization header, so fetch it as a blob and save it. */
  const download = async (releaseId: string, artifactId: string, filename: string) => {
    setBusy(artifactId);
    setError(null);
    try {
      await downloadArtifact(releaseId, artifactId, filename);
    } catch (e) {
      setError(downloadErrorKind(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {error ? <p role="alert" className="mb-5 rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger">{t(`errors.${error}`)}</p> : null}
      <div className="space-y-5">
        {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Skeleton className="h-64" /> : !q.data?.items.length ? <EmptyState>{t('empty')}</EmptyState> : q.data.items.map((r) => {
          // The server decides (published on or before the license's updatesUntil, license ACTIVE).
          const locked = !r.downloadable;
          const notes = noteLines(r.releaseNotes);
          return (
            <Card key={r.id} className={locked ? 'opacity-75' : undefined}>
              <CardContent className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <h2 className="font-mono text-xl font-bold">v{r.version}</h2>
                    <Badge tone={r.channel === 'STABLE' ? 'success' : 'warning'}>{r.channel === 'STABLE' ? t('stable') : t('beta')}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{t('published')}: {formatDate(r.publishedAt, locale)}</p>
                </div>

                {notes.length ? (
                  <>
                    <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('notes')}</p>
                    <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-sm text-muted-foreground">{notes.map((n, i) => <li key={`${i}-${n}`}>{n}</li>)}</ul>
                  </>
                ) : null}

                {locked ? (
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warning-soft px-4 py-3 text-sm">
                    <span className="flex items-center gap-2 font-semibold text-warning"><Lock className="h-4 w-4" aria-hidden="true" />{t('locked')}</span>
                    <span className="text-warning">{t('lockedHint')}</span>
                    <Button asChild size="sm" variant="outline"><Link href="/client-hub/licenses">{tl('renew')}</Link></Button>
                  </div>
                ) : (
                  <ul className="relative mt-5 divide-y divide-border rounded-xl border border-border">
                    {r.artifacts.map((f) => (
                      <li key={f.id} className="relative flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        {busy === f.id ? <BrandLoader variant="overlay" size={36} label={t('preparing')} /> : null}
                        <div className="min-w-0">
                          <p className="truncate font-mono text-sm font-semibold">{f.filename}</p>
                          <p className="tabular text-xs text-muted-foreground">{bytesToMb(f.sizeBytes).toFixed(1)} MB · {t('checksum')} {f.sha256.slice(0, 12)}…</p>
                        </div>
                        <Button size="sm" onClick={() => void download(r.id, f.id, f.filename)} disabled={busy !== null} aria-label={`${t('download')} ${f.filename}`}><Download className="h-4 w-4" aria-hidden="true" />{t('download')}</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </>
  );
}
