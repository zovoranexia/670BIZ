'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Bold, Code, Heading2, Italic, Link2, List, ListOrdered, Quote } from 'lucide-react';
import { z } from 'zod';
import { useApiMutation, useCan, useErrorMessage } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Label, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { cn } from '@/lib/utils';
import { MarkdownView } from './markdown-view';
import { fieldErrors } from './support-shared';
import { categoryOptions, KB_LOCALES, KB_STATUSES, KB_VISIBILITIES, slugifyClient, useKbCategories, type KbArticle } from './kb-shared';

export interface EditorSeed {
  article?: KbArticle | null;
  /** Creating a translation of this article. */
  translationOf?: KbArticle | null;
  locale?: string;
}

type Format = 'bold' | 'italic' | 'heading' | 'ul' | 'ol' | 'quote' | 'code' | 'link';

/** Wraps the selection (or inserts a template) for a markdown format; returns the new text and selection. */
export function applyFormat(text: string, start: number, end: number, kind: Format): { text: string; start: number; end: number } {
  const sel = text.slice(start, end);
  const wrap = (mark: string, placeholder: string) => {
    const inner = sel || placeholder;
    return { text: text.slice(0, start) + mark + inner + mark + text.slice(end), start: start + mark.length, end: start + mark.length + inner.length };
  };
  const linePrefix = (prefix: (i: number) => string, placeholder: string) => {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const block = (sel || placeholder).split('\n').map((l, i) => prefix(i) + l).join('\n');
    const next = text.slice(0, lineStart) + block + text.slice(end);
    return { text: next, start: lineStart, end: lineStart + block.length };
  };
  switch (kind) {
    case 'bold':
      return wrap('**', 'bold');
    case 'italic':
      return wrap('*', 'italic');
    case 'code':
      return wrap('`', 'code');
    case 'heading':
      return linePrefix(() => '## ', 'Heading');
    case 'ul':
      return linePrefix(() => '- ', 'Item');
    case 'ol':
      return linePrefix((i) => `${i + 1}. `, 'Item');
    case 'quote':
      return linePrefix(() => '> ', 'Quote');
    case 'link': {
      const label = sel || 'link text';
      const url = 'https://';
      const out = text.slice(0, start) + `[${label}](${url})` + text.slice(end);
      const urlStart = start + label.length + 3;
      return { text: out, start: urlStart, end: urlStart + url.length };
    }
  }
}

const FORM_ID = 'kb-article-form';

export function KbArticleEditor({ seed, onCancel, onSaved }: { seed: EditorSeed; onCancel: () => void; onSaved: (id: string) => void }) {
  const t = useTranslations('bo.kb');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const canPublish = useCan('kb_article:publish');
  const cats = useKbCategories();
  const options = useMemo(() => categoryOptions(cats.data ?? []), [cats.data]);
  const article = seed.article ?? null;
  const source = seed.translationOf ?? null;
  const [serverError, setServerError] = useState<string | null>(null);
  const [slugTouched, setSlugTouched] = useState(!!article || !!source);
  const [pane, setPane] = useState<'write' | 'preview'>('write');
  const area = useRef<HTMLTextAreaElement | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        title: z.string().trim().min(3, t('errors.titleShort')).max(200),
        slug: z.string().trim().max(100).refine((v) => !v || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v), t('errors.slug')),
        excerpt: z.string().trim().max(400),
        body: z.string().max(100_000),
        categoryId: z.string(),
        locale: z.enum(KB_LOCALES),
        visibility: z.enum(KB_VISIBILITIES),
        status: z.enum(KB_STATUSES),
        tags: z.string().max(600),
      }),
    [t],
  );
  type Values = z.infer<typeof schema>;

  const initial = (): Values => ({
    title: article?.title ?? (source ? source.title : ''),
    slug: article?.slug ?? source?.slug ?? '',
    excerpt: article?.excerpt ?? '',
    body: article?.body ?? '',
    categoryId: article?.categoryId ?? source?.categoryId ?? '',
    locale: (article?.locale ?? seed.locale ?? 'en') as Values['locale'],
    visibility: article?.visibility ?? source?.visibility ?? 'PUBLIC',
    status: article?.status ?? 'DRAFT',
    tags: (article?.tags ?? source?.tags ?? []).join(', '),
  });
  const { register, handleSubmit, reset, setValue, getValues, setError, watch, control, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(), mode: 'onBlur' });
  const { errors } = formState;
  useEffect(() => reset(initial()), [article?.id, source?.id, seed.locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = watch('title');
  const body = watch('body');
  useEffect(() => {
    if (!slugTouched) setValue('slug', slugifyClient(title));
  }, [title, slugTouched, setValue]);

  const save = useApiMutation<Values, { id: string }>({
    resource: ['kb', 'kb-categories'],
    silentError: true,
    successMessage: article ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => {
      const common = {
        title: v.title,
        ...(v.slug ? { slug: v.slug } : {}),
        excerpt: v.excerpt || null,
        body: v.body,
        categoryId: v.categoryId || null,
        locale: v.locale,
        visibility: v.visibility,
        status: v.status,
        tags: v.tags.split(',').map((x) => x.trim()).filter(Boolean),
      };
      return article ? api(`/support/kb/articles/${article.id}`, { method: 'PATCH', body: common }) : api('/support/kb/articles', { method: 'POST', body: { ...common, ...(source ? { translationOfId: source.id } : {}) } });
    },
    onSuccess: (r) => onSaved(r.id),
  });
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

  const format = (kind: Format) => {
    const el = area.current;
    const cur = getValues('body');
    const r = applyFormat(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, kind);
    setValue('body', r.text, { shouldDirty: true });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.start, r.end);
    });
  };
  const tools: { kind: Format; icon: typeof Bold }[] = [
    { kind: 'bold', icon: Bold },
    { kind: 'italic', icon: Italic },
    { kind: 'heading', icon: Heading2 },
    { kind: 'ul', icon: List },
    { kind: 'ol', icon: ListOrdered },
    { kind: 'quote', icon: Quote },
    { kind: 'code', icon: Code },
    { kind: 'link', icon: Link2 },
  ];

  const statusOptions = canPublish ? KB_STATUSES : (['DRAFT'] as const);

  return (
    <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-4">
      {serverError ? (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          {serverError}
        </p>
      ) : null}
      {source ? <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">{t('editor.translationOf', { title: source.title })}</p> : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Field id="kb-title" label={t('fields.title')} required error={errors.title?.message} className="md:col-span-2">
          {(aria) => <Input {...aria} maxLength={200} {...register('title')} />}
        </Field>
        <Field id="kb-slug" label={t('fields.slug')} error={errors.slug?.message} hint={t('editor.slugHint')}>
          {(aria) => (
            <Input
              {...aria}
              {...register('slug', {
                onChange: () => setSlugTouched(true),
              })}
            />
          )}
        </Field>
        <Field id="kb-category" label={t('fields.category')}>
          {(aria) => (
            <Select {...aria} {...register('categoryId')}>
              <option value="">{t('editor.noCategory')}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="kb-locale" label={t('fields.language')}>
          {(aria) => (
            <Select {...aria} {...register('locale')}>
              {KB_LOCALES.map((l) => (
                <option key={l} value={l}>
                  {t(`locale.${l}` as 'locale.en')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="kb-visibility" label={t('fields.visibility')} hint={t('editor.visibilityHint')}>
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
        <Field id="kb-status" label={t('fields.status')} hint={canPublish ? undefined : t('editor.publishHint')}>
          {(aria) => (
            <Select {...aria} {...register('status')} disabled={!canPublish && article?.status !== undefined && article.status !== 'DRAFT'}>
              {(!canPublish && article && article.status !== 'DRAFT' ? [article.status] : statusOptions).map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}` as 'status.DRAFT')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="kb-tags" label={t('fields.tags')} hint={t('editor.tagsHint')} error={errors.tags?.message}>
          {(aria) => <Input {...aria} {...register('tags')} />}
        </Field>
        <Field id="kb-excerpt" label={t('fields.excerpt')} error={errors.excerpt?.message} hint={t('editor.excerptHint')} className="md:col-span-2">
          {(aria) => <Textarea {...aria} rows={2} maxLength={400} {...register('excerpt')} />}
        </Field>
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="kb-body" className="mb-0">
            {t('fields.body')}
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">({t('editor.markdown')})</span>
          </Label>
          <div role="group" aria-label={t('editor.toolbar')} className="flex flex-wrap gap-1">
            {tools.map(({ kind, icon: Icon }) => (
              <Button key={kind} type="button" variant="outline" size="sm" className="h-8 w-8 p-0" aria-label={t(`editor.format.${kind}` as 'editor.format.bold')} title={t(`editor.format.${kind}` as 'editor.format.bold')} onClick={() => format(kind)}>
                <Icon className="h-4 w-4" aria-hidden="true" />
              </Button>
            ))}
          </div>
        </div>
        <div role="group" aria-label={t('editor.view')} className="mb-2 inline-flex rounded-lg border border-border bg-surface-sunken p-0.5 md:hidden">
          {(['write', 'preview'] as const).map((p) => (
            <button key={p} type="button" aria-pressed={pane === p} onClick={() => setPane(p)} className={cn('rounded-md px-3 py-1 text-sm font-semibold', pane === p ? 'bg-surface shadow-sm' : 'text-muted-foreground')}>
              {t(`editor.${p}` as 'editor.write')}
            </button>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className={cn(pane === 'preview' ? 'hidden md:block' : '')}>
            <Controller
              control={control}
              name="body"
              render={({ field }) => (
                <Textarea
                  id="kb-body"
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  ref={(el) => {
                    field.ref(el);
                    area.current = el;
                  }}
                  rows={18}
                  spellCheck
                  aria-invalid={!!errors.body}
                  className="min-h-[24rem] font-mono text-[13px] leading-relaxed"
                />
              )}
            />
            {errors.body ? (
              <p role="alert" className="mt-1.5 text-xs font-medium text-danger">
                {errors.body.message}
              </p>
            ) : null}
          </div>
          <div className={cn('min-h-[24rem] rounded-lg border border-border bg-surface p-4', pane === 'write' ? 'hidden md:block' : '')} aria-label={t('editor.preview')} role="region">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('editor.preview')}</p>
            {body.trim() ? <MarkdownView source={body} /> : <p className="text-sm text-muted-foreground">{t('editor.previewEmpty')}</p>}
          </div>
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">{t('editor.safeNote')}</p>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {tc('actions.cancel')}
        </Button>
        <Button type="submit" form={FORM_ID} disabled={save.isPending}>
          {tc('actions.save')}
        </Button>
      </div>
    </form>
  );
}
