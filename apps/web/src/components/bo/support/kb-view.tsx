'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowDown, ArrowUp, Eye, FolderPlus, Pencil, Plus, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { Can, DataTable, ErrorState, FormSheet, PageHeader, RowLink, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link } from '@/i18n/navigation';
import { formatDate } from '@/lib/format';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { fieldErrors } from './support-shared';
import { categoryOptions, KB_LOCALES, KB_STATUSES, KB_VISIBILITIES, KbStatusBadge, slugifyClient, useKbCategories, type KbArticleRow, type KbCategory } from './kb-shared';

export function KbView() {
  const t = useTranslations('bo.kb');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const canCreate = useCan('kb_article:create');
  const canUpdate = useCan('kb_article:update');
  const ls = useListState<{ categoryId: string; status: string; visibility: string; locale: string }>({ categoryId: '', status: '', visibility: '', locale: '' });
  const list = useList<KbArticleRow>('kb', '/support/kb/articles', ls.params);
  const cats = useKbCategories();
  const [catSheet, setCatSheet] = useState<{ open: boolean; category: KbCategory | null }>({ open: false, category: null });
  const f = ls.filters;
  const options = useMemo(() => categoryOptions(cats.data ?? []), [cats.data]);

  const cols = useMemo<Column<KbArticleRow>[]>(
    () => [
      {
        key: 'title',
        header: t('columns.title'),
        sortable: true,
        className: 'max-w-[24rem]',
        cell: (r) => (
          <div className="min-w-0">
            <RowLink href={`/app/support/kb/${r.id}`} className="block truncate">
              {r.title}
            </RowLink>
            {r.excerpt ? <p className="truncate text-xs text-muted-foreground">{r.excerpt}</p> : null}
          </div>
        ),
      },
      { key: 'category', header: t('columns.category'), hideBelow: 'md', cell: (r) => r.category?.name ?? <span className="text-muted-foreground">—</span> },
      { key: 'status', header: t('columns.status'), cell: (r) => <KbStatusBadge status={r.status} /> },
      { key: 'visibility', header: t('columns.visibility'), hideBelow: 'sm', cell: (r) => <Badge tone={r.visibility === 'PUBLIC' ? 'brand' : 'neutral'}>{t(`visibility.${r.visibility}` as 'visibility.PUBLIC')}</Badge> },
      { key: 'locale', header: t('columns.language'), hideBelow: 'lg', cell: (r) => <span className="uppercase">{r.locale}</span> },
      {
        key: 'stats',
        header: t('columns.feedback'),
        hideBelow: 'lg',
        cell: (r) => (
          <span className="tabular inline-flex items-center gap-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1" title={t('columns.views')}>
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">{t('columns.views')}</span>
              {r.viewCount}
            </span>
            <span className="inline-flex items-center gap-1" title={t('helpful.yes')}>
              <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">{t('helpful.yes')}</span>
              {r.helpfulYes}
            </span>
            <span className="inline-flex items-center gap-1" title={t('helpful.no')}>
              <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">{t('helpful.no')}</span>
              {r.helpfulNo}
            </span>
          </span>
        ),
      },
      { key: 'updatedAt', header: t('columns.updated'), sortable: true, hideBelow: 'md', cell: (r) => <span className="tabular text-muted-foreground">{formatDate(r.updatedAt, locale)}</span> },
    ],
    [t, locale],
  );

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Can permission="kb_article:create">
            <Button asChild size="sm">
              <Link href="/app/support/kb/new">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('newArticle')}
              </Link>
            </Button>
          </Can>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <CategoriesPanel
          cats={cats.data}
          loading={cats.isLoading}
          error={cats.error}
          onRetry={() => void cats.refetch()}
          selected={f.categoryId}
          onSelect={(id) => ls.setFilters({ categoryId: id })}
          canCreate={canCreate}
          canUpdate={canUpdate}
          onEdit={(c) => setCatSheet({ open: true, category: c })}
          onCreate={() => setCatSheet({ open: true, category: null })}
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
          rowHref={(r) => `/app/support/kb/${r.id}`}
          onPage={ls.setPage}
          onPageSize={ls.setPageSize}
          search={ls.search}
          onSearch={ls.setSearch}
          searchPlaceholder={t('searchPlaceholder')}
          sort={ls.sort}
          onSort={ls.toggleSort}
          emptyTitle={t('empty.title')}
          emptyBody={t('empty.body')}
          toolbar={
            <>
              <Select aria-label={t('filters.status')} value={f.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-[8rem]">
                <option value="">{t('filters.allStatuses')}</option>
                {KB_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}` as 'status.DRAFT')}
                  </option>
                ))}
              </Select>
              <Select aria-label={t('filters.visibility')} value={f.visibility} onChange={(e) => ls.setFilters({ visibility: e.target.value })} className="h-9 w-auto min-w-[8rem]">
                <option value="">{t('filters.allVisibilities')}</option>
                {KB_VISIBILITIES.map((v) => (
                  <option key={v} value={v}>
                    {t(`visibility.${v}` as 'visibility.PUBLIC')}
                  </option>
                ))}
              </Select>
              <Select aria-label={t('filters.language')} value={f.locale} onChange={(e) => ls.setFilters({ locale: e.target.value })} className="h-9 w-auto min-w-[8rem]">
                <option value="">{t('filters.allLanguages')}</option>
                {KB_LOCALES.map((l) => (
                  <option key={l} value={l}>
                    {t(`locale.${l}` as 'locale.en')}
                  </option>
                ))}
              </Select>
            </>
          }
        />
      </div>
      <CategorySheet open={catSheet.open} onOpenChange={(o) => setCatSheet((s) => ({ ...s, open: o }))} category={catSheet.category} options={options} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------- categories

function CategoriesPanel({
  cats,
  loading,
  error,
  onRetry,
  selected,
  onSelect,
  canCreate,
  canUpdate,
  onEdit,
  onCreate,
}: {
  cats: KbCategory[] | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  selected: string;
  onSelect: (id: string) => void;
  canCreate: boolean;
  canUpdate: boolean;
  onEdit: (c: KbCategory) => void;
  onCreate: () => void;
}) {
  const t = useTranslations('bo.kb');
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const reorder = useApiMutation<string[]>({ resource: 'kb-categories', silentError: true, mutationFn: (ids) => api('/support/kb/categories/reorder', { method: 'POST', body: { ids } }) });
  const rows = cats ?? [];
  const total = rows.reduce((n, c) => n + c.articleCount, 0);

  /** Moves a category one step among its siblings (same parent) and persists the new order for the whole list. */
  const move = (c: KbCategory, dir: -1 | 1) => {
    const siblings = rows.filter((x) => x.parentId === c.parentId);
    const i = siblings.findIndex((x) => x.id === c.id);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    const reordered = [...siblings];
    [reordered[i], reordered[j]] = [reordered[j]!, reordered[i]!];
    const queue = [...reordered];
    const ids = rows.map((x) => (x.parentId === c.parentId ? queue.shift()!.id : x.id));
    reorder.mutate(ids, { onError: (e) => toast.error(errorMessage(e)) });
  };

  // Depth-first order so children follow their parent.
  const ordered = useMemo(() => {
    const out: { cat: KbCategory; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const c of rows.filter((x) => x.parentId === parent)) {
        out.push({ cat: c, depth });
        if (depth < 6) walk(c.id, depth + 1);
      }
    };
    walk(null, 0);
    for (const c of rows) if (!out.some((o) => o.cat.id === c.id)) out.push({ cat: c, depth: 0 });
    return out;
  }, [rows]);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
        <CardTitle className="text-base">{t('categories.title')}</CardTitle>
        {canCreate ? (
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={onCreate} aria-label={t('categories.new')}>
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="p-2 pt-0">
        {error && !cats ? <ErrorState error={error} onRetry={onRetry} /> : null}
        {loading ? (
          <div className="space-y-2 p-2">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-full" />
          </div>
        ) : null}
        {!loading && cats ? (
          <ul>
            <li>
              <button type="button" aria-current={selected === '' ? 'true' : undefined} onClick={() => onSelect('')} className={cn('flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', selected === '' ? 'bg-brand-tint font-semibold text-brand-primary' : 'hover:bg-surface-sunken')}>
                <span>{t('categories.all')}</span>
                <span className="tabular text-xs text-muted-foreground">{total}</span>
              </button>
            </li>
            {ordered.map(({ cat, depth }) => {
              const siblings = rows.filter((x) => x.parentId === cat.parentId);
              const idx = siblings.findIndex((x) => x.id === cat.id);
              return (
                <li key={cat.id} className="group flex items-center gap-1" style={{ paddingLeft: depth * 12 }}>
                  <button type="button" aria-current={selected === cat.id ? 'true' : undefined} onClick={() => onSelect(cat.id)} className={cn('flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', selected === cat.id ? 'bg-brand-tint font-semibold text-brand-primary' : 'hover:bg-surface-sunken')}>
                    <span className="truncate">
                      {cat.name}
                      {cat.visibility === 'INTERNAL' ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">({t('visibility.INTERNAL')})</span> : null}
                    </span>
                    <span className="tabular text-xs text-muted-foreground">{cat.articleCount}</span>
                  </button>
                  {canUpdate ? (
                    <span className="flex shrink-0">
                      <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={t('categories.moveUp', { name: cat.name })} disabled={idx <= 0 || reorder.isPending} onClick={() => move(cat, -1)}>
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={t('categories.moveDown', { name: cat.name })} disabled={idx === siblings.length - 1 || reorder.isPending} onClick={() => move(cat, 1)}>
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={t('categories.edit', { name: cat.name })} onClick={() => onEdit(cat)}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </span>
                  ) : null}
                </li>
              );
            })}
            {rows.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">{t('categories.empty')}</li> : null}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

const CAT_FORM = 'kb-category-form';

function CategorySheet({ open, onOpenChange, category, options }: { open: boolean; onOpenChange: (o: boolean) => void; category: KbCategory | null; options: { id: string; label: string }[] }) {
  const t = useTranslations('bo.kb');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const canDelete = useCan('kb_article:delete');
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(2, tc('errors.required')).max(100),
        slug: z.string().trim().max(100).refine((v) => !v || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v), t('errors.slug')),
        parentId: z.string(),
        description: z.string().trim().max(500),
        visibility: z.enum(KB_VISIBILITIES),
      }),
    [t, tc],
  );
  type Values = z.infer<typeof schema>;
  const initial = (): Values => ({ name: category?.name ?? '', slug: category?.slug ?? '', parentId: category?.parentId ?? '', description: category?.description ?? '', visibility: category?.visibility ?? 'PUBLIC' });
  const { register, handleSubmit, reset, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { errors } = formState;
  useEffect(() => {
    if (open) {
      reset(initial());
      setServerError(null);
    }
  }, [open, category?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useApiMutation<Values>({
    resource: ['kb-categories', 'kb'],
    silentError: true,
    successMessage: category ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => {
      const body = { name: v.name, ...(v.slug ? { slug: v.slug } : {}), parentId: v.parentId || null, description: v.description || null, visibility: v.visibility };
      return category ? api(`/support/kb/categories/${category.id}`, { method: 'PATCH', body }) : api('/support/kb/categories', { method: 'POST', body });
    },
    onSuccess: () => onOpenChange(false),
  });
  const del = useApiMutation<string>({ resource: ['kb-categories', 'kb'], silentError: true, mutationFn: (id) => api(`/support/kb/categories/${id}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: () => onOpenChange(false) });

  const submit = handleSubmit((v) => {
    setServerError(null);
    save.mutate(v, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const keys = Object.keys(fe);
        if (keys.length) keys.forEach((k) => setError(k as keyof Values, { message: fe[k] }));
        else setServerError(errorMessage(e));
      },
    });
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={category ? t('categories.editTitle') : t('categories.new')}
      footer={
        <>
          {category && canDelete ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto text-danger"
              onClick={async () => {
                if (await confirm({ danger: true, body: t('categories.deleteBody') })) del.mutate(category.id, { onError: (e) => toast.error(errorMessage(e)) });
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {tc('actions.delete')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={CAT_FORM} disabled={save.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={CAT_FORM} onSubmit={submit} noValidate className="space-y-4">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="kc-name" label={tc('fields.name')} required error={errors.name?.message}>
          {(aria) => <Input {...aria} maxLength={100} {...register('name')} />}
        </Field>
        <Field id="kc-slug" label={t('fields.slug')} error={errors.slug?.message} hint={t('categories.slugHint')}>
          {(aria) => <Input {...aria} placeholder={slugifyClient(category?.name ?? '') || 'billing'} {...register('slug')} />}
        </Field>
        <Field id="kc-parent" label={t('categories.parent')}>
          {(aria) => (
            <Select {...aria} {...register('parentId')}>
              <option value="">{t('categories.noParent')}</option>
              {options
                .filter((o) => o.id !== category?.id)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field id="kc-visibility" label={t('fields.visibility')} hint={t('categories.visibilityHint')}>
          {(aria) => (
            <Select {...aria} {...register('visibility')}>
              {KB_VISIBILITIES.map((v) => (
                <option key={v} value={v}>
                  {t(`visibility.${v}` as 'visibility.PUBLIC')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="kc-desc" label={tc('fields.description')} error={errors.description?.message}>
          {(aria) => <Textarea {...aria} rows={3} maxLength={500} {...register('description')} />}
        </Field>
      </form>
    </FormSheet>
  );
}
