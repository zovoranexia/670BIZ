'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { formatDate } from '@/lib/format';
import { DataTable, PageHeader, RowLink, StatusBadge, useCan, useList, useListState, type Column } from '@/components/bo';
import { ReleaseFormSheet, type Release } from './releases-form';
import { toneFor } from './platform2-ui';

export const releaseDownloads = (r: Release) => r.artifacts.reduce((n, a) => n + a.downloadCount, 0);

export function ReleasesView() {
  const t = useTranslations('bo.platform.releases');
  const locale = useLocale();
  const canManage = useCan('release:manage');
  const ls = useListState({ published: '' });
  const list = useList<Release>('platform-releases', '/licensing/releases', ls.params);
  const [creating, setCreating] = useState(false);

  const cols: Column<Release>[] = [
    { key: 'version', header: t('columns.version'), cell: (r) => <RowLink href={`/app/platform/releases/${r.id}`}>v{r.version}</RowLink> },
    { key: 'title', header: t('columns.title'), hideBelow: 'sm', cell: (r) => r.title ?? <span className="text-muted-foreground">-</span> },
    { key: 'channel', header: t('columns.channel'), cell: (r) => <StatusBadge status={r.channel} label={t(`channel.${r.channel}`)} tone={toneFor(r.channel)} /> },
    {
      key: 'status',
      header: t('columns.status'),
      cell: (r) => {
        const s = r.isPublished ? 'PUBLISHED' : 'DRAFT';
        return <StatusBadge status={s} label={t(`status.${s}`)} />;
      },
    },
    { key: 'publishedAt', header: t('columns.publishedAt'), hideBelow: 'md', cell: (r) => (r.publishedAt ? formatDate(r.publishedAt, locale) : '-') },
    { key: 'artifacts', header: t('columns.artifacts'), align: 'right', hideBelow: 'md', cell: (r) => <span className="tabular">{r.artifacts.length}</span> },
    { key: 'downloads', header: t('columns.downloads'), align: 'right', hideBelow: 'lg', cell: (r) => <span className="tabular">{releaseDownloads(r)}</span> },
  ];

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('new')}
            </Button>
          ) : null
        }
      />
      <DataTable
        caption={t('title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        rowHref={(r) => `/app/platform/releases/${r.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('searchPlaceholder')}
        emptyTitle={t('empty.title')}
        emptyBody={t('empty.body')}
        toolbar={
          <Select aria-label={t('filters.label')} value={String(ls.filters.published ?? '')} onChange={(e) => ls.setFilters({ published: e.target.value })} className="h-9 w-auto min-w-[10rem]">
            <option value="">{t('filters.all')}</option>
            <option value="true">{t('filters.published')}</option>
            <option value="false">{t('filters.draft')}</option>
          </Select>
        }
      />
      <ReleaseFormSheet open={creating} onOpenChange={setCreating} />
    </>
  );
}
