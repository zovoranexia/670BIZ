'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Eye, Languages, Pencil, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { boKey, ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useToast } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label, Select } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { formatDate } from '@/lib/format';
import { api } from '@/lib/http';
import { KbArticleEditor } from './kb-editor';
import { KB_LOCALES, KbStatusBadge, type KbArticle } from './kb-shared';
import { MarkdownView } from './markdown-view';

function useArticle(id: string | null) {
  return useQuery({ queryKey: boKey('kb', 'article', id), queryFn: ({ signal }) => api<KbArticle>(`/support/kb/articles/${id}`, { signal }), enabled: id !== null });
}

/** `/app/support/kb/new` (optionally `?translationOf=<id>&locale=pt`). */
export function KbNewView() {
  const t = useTranslations('bo.kb');
  const router = useRouter();
  const sp = useSearchParams();
  const translationOf = sp.get('translationOf');
  const locale = sp.get('locale') ?? undefined;
  const source = useArticle(translationOf);
  if (translationOf && source.isError) return <ErrorState error={source.error} onRetry={() => void source.refetch()} />;
  if (translationOf && !source.data) return <Skeleton className="h-96 w-full" />;
  return (
    <>
      <BackLink />
      <PageHeader title={translationOf ? t('editor.newTranslation') : t('newArticle')} />
      <KbArticleEditor seed={{ translationOf: source.data ?? null, locale }} onCancel={() => router.push('/app/support/kb')} onSaved={(id) => router.push(`/app/support/kb/${id}`)} />
    </>
  );
}

function BackLink() {
  const t = useTranslations('bo.kb');
  return (
    <div className="mb-3">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/app/support/kb">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t('back')}
        </Link>
      </Button>
    </div>
  );
}

export function KbArticleView({ id }: { id: string }) {
  const t = useTranslations('bo.kb');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canUpdate = useCan('kb_article:update');
  const canDelete = useCan('kb_article:delete');
  const canPublish = useCan('kb_article:publish');
  const canCreate = useCan('kb_article:create');
  const q = useArticle(id);
  const [editing, setEditing] = useState(false);
  const [voted, setVoted] = useState<boolean | null>(null);
  const [newLocale, setNewLocale] = useState('');
  const counted = useRef<string | null>(null);

  // A team member opened the article: count one view (once per article per visit).
  useEffect(() => {
    if (q.data && counted.current !== id) {
      counted.current = id;
      void api(`/support/kb/articles/${id}/view`, { method: 'POST', body: {} }).catch(() => undefined);
    }
  }, [q.data, id]);

  const setStatus = useApiMutation<'PUBLISHED' | 'DRAFT'>({
    resource: ['kb', 'kb-categories'],
    silentError: true,
    mutationFn: (status) => api(`/support/kb/articles/${id}`, { method: 'PATCH', body: { status } }),
    successMessage: tc('toast.updated'),
  });
  const remove = useApiMutation<void>({ resource: ['kb', 'kb-categories'], mutationFn: () => api(`/support/kb/articles/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: () => router.push('/app/support/kb') });
  const vote = useApiMutation<boolean>({
    resource: 'kb',
    silentError: true,
    mutationFn: (helpful) => api(`/support/kb/articles/${id}/feedback`, { method: 'POST', body: { helpful } }),
    onSuccess: (_r, helpful) => {
      setVoted(helpful);
      toast.success(t('helpful.thanks'));
    },
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const a = q.data;
  if (!a) return <Skeleton className="h-96 w-full" />;

  const taken = new Set([a.locale, ...a.translations.map((x) => x.locale)]);
  const missing = KB_LOCALES.filter((l) => !taken.has(l));

  if (editing) {
    return (
      <>
        <PageHeader title={t('editor.editTitle')} subtitle={a.title} />
        <KbArticleEditor seed={{ article: a }} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
      </>
    );
  }

  return (
    <>
      <BackLink />
      <PageHeader
        title={a.title}
        subtitle={a.excerpt ?? undefined}
        actions={
          <>
            <KbStatusBadge status={a.status} />
            <Badge tone={a.visibility === 'PUBLIC' ? 'brand' : 'neutral'}>{t(`visibility.${a.visibility}` as 'visibility.PUBLIC')}</Badge>
            {canPublish && a.status !== 'PUBLISHED' ? (
              <Button size="sm" onClick={() => setStatus.mutate('PUBLISHED', { onError: (e) => toast.error(errorMessage(e)) })} disabled={setStatus.isPending}>
                {t('actions.publish')}
              </Button>
            ) : null}
            {canPublish && a.status === 'PUBLISHED' ? (
              <Button size="sm" variant="outline" onClick={() => setStatus.mutate('DRAFT', { onError: (e) => toast.error(errorMessage(e)) })} disabled={setStatus.isPending}>
                {t('actions.unpublish')}
              </Button>
            ) : null}
            {canUpdate ? (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                onClick={async () => {
                  if (await confirm({ danger: true, body: t('actions.deleteBody') })) remove.mutate(undefined, { onError: (e) => toast.error(errorMessage(e)) });
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Card>
          <CardContent className="p-5 sm:p-6">
            {a.body.trim() ? <MarkdownView source={a.body} className="text-base" /> : <p className="text-sm text-muted-foreground">{t('editor.previewEmpty')}</p>}
            <div className="mt-8 border-t border-border pt-4" role="group" aria-labelledby="kb-helpful">
              <p id="kb-helpful" className="mb-2 text-sm font-medium">
                {t('helpful.question')}
              </p>
              <div className="flex gap-2">
                <Button type="button" variant={voted === true ? 'primary' : 'outline'} size="sm" aria-pressed={voted === true} disabled={voted !== null || vote.isPending} onClick={() => vote.mutate(true, { onError: (e) => toast.error(errorMessage(e)) })}>
                  <ThumbsUp className="h-4 w-4" aria-hidden="true" />
                  {t('helpful.yes')}
                </Button>
                <Button type="button" variant={voted === false ? 'primary' : 'outline'} size="sm" aria-pressed={voted === false} disabled={voted !== null || vote.isPending} onClick={() => vote.mutate(false, { onError: (e) => toast.error(errorMessage(e)) })}>
                  <ThumbsDown className="h-4 w-4" aria-hidden="true" />
                  {t('helpful.no')}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <aside aria-label={t('meta.title')} className="space-y-4">
          <Card>
            <CardContent className="space-y-3 p-4 text-sm">
              <dl className="space-y-2">
                {(
                  [
                    ['category', a.category?.name ?? '—'],
                    ['language', t(`locale.${a.locale}` as 'locale.en')],
                    ['slug', a.slug],
                    ['author', a.author?.name ?? '—'],
                    ['published', a.publishedAt ? formatDate(a.publishedAt, locale) : '—'],
                    ['updated', formatDate(a.updatedAt, locale)],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-2">
                    <dt className="text-muted-foreground">{t(`meta.${k}` as 'meta.category')}</dt>
                    <dd className="break-all text-right font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="flex items-center gap-3 border-t border-border pt-3 text-xs text-muted-foreground tabular">
                <span className="inline-flex items-center gap-1">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('meta.views', { count: a.viewCount })}
                </span>
                <span className="inline-flex items-center gap-1">
                  <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                  {a.helpfulYes}
                </span>
                <span className="inline-flex items-center gap-1">
                  <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                  {a.helpfulNo}
                </span>
              </p>
              {a.tags.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('fields.tags')}>
                  {a.tags.map((tag) => (
                    <li key={tag}>
                      <Badge tone="brand">{tag}</Badge>
                    </li>
                  ))}
                </ul>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3 p-4 text-sm">
              <h2 className="flex items-center gap-2 font-semibold">
                <Languages className="h-4 w-4" aria-hidden="true" />
                {t('translations.title')}
              </h2>
              {a.translations.length === 0 ? <p className="text-muted-foreground">{t('translations.none')}</p> : null}
              <ul className="space-y-1">
                {a.translations.map((x) => (
                  <li key={x.id}>
                    <Link href={`/app/support/kb/${x.id}`} className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-surface-sunken">
                      <span className="truncate">
                        <span className="mr-2 font-semibold uppercase">{x.locale}</span>
                        {x.title}
                      </span>
                      <KbStatusBadge status={x.status} />
                    </Link>
                  </li>
                ))}
              </ul>
              {canCreate && missing.length ? (
                <div className="space-y-2 border-t border-border pt-3">
                  <Label htmlFor="kb-newlocale">{t('translations.add')}</Label>
                  <div className="flex gap-2">
                    <Select id="kb-newlocale" value={newLocale} onChange={(e) => setNewLocale(e.target.value)} className="h-9">
                      <option value="">{t('translations.pick')}</option>
                      {missing.map((l) => (
                        <option key={l} value={l}>
                          {t(`locale.${l}` as 'locale.en')}
                        </option>
                      ))}
                    </Select>
                    <Button asChild size="sm" variant="outline" className={newLocale ? '' : 'pointer-events-none opacity-50'} aria-disabled={!newLocale}>
                      <Link href={`/app/support/kb/new?translationOf=${a.id}&locale=${newLocale || 'en'}`} tabIndex={newLocale ? 0 : -1}>
                        {tc('actions.add')}
                      </Link>
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
