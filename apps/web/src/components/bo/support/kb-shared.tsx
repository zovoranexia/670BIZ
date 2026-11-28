'use client';

import { useTranslations } from 'next-intl';
import { StatusBadge, useResource } from '@/components/bo';

export const KB_LOCALES = ['en', 'pt', 'tet', 'id'] as const;
export const KB_STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
export const KB_VISIBILITIES = ['PUBLIC', 'INTERNAL'] as const;

export interface KbCategory {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  visibility: 'PUBLIC' | 'INTERNAL';
  sortOrder: number;
  articleCount: number;
}

export interface KbArticleRow {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  locale: string;
  translationGroupId: string | null;
  visibility: 'PUBLIC' | 'INTERNAL';
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  tags: string[];
  viewCount: number;
  helpfulYes: number;
  helpfulNo: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  categoryId: string | null;
  category: { id: string; name: string; slug: string } | null;
}

export interface KbArticle extends KbArticleRow {
  body: string;
  author: { id: string; name: string } | null;
  translations: { id: string; locale: string; slug: string; status: string; title: string }[];
}

export function useKbCategories() {
  return useResource<KbCategory[]>('kb-categories', '/support/kb/categories');
}

/** "Parent / Child" labels, ordered as a tree, for pickers. */
export function categoryOptions(cats: KbCategory[]): { id: string; label: string }[] {
  const byParent = new Map<string | null, KbCategory[]>();
  for (const c of cats) byParent.set(c.parentId, [...(byParent.get(c.parentId) ?? []), c]);
  const out: { id: string; label: string }[] = [];
  const walk = (parent: string | null, prefix: string, depth: number) => {
    for (const c of byParent.get(parent) ?? []) {
      out.push({ id: c.id, label: prefix + c.name });
      if (depth < 8) walk(c.id, `${prefix}${c.name} / `, depth + 1);
    }
  };
  walk(null, '', 0);
  // categories whose parent is missing from the list still need to be selectable
  for (const c of cats) if (!out.some((o) => o.id === c.id)) out.push({ id: c.id, label: c.name });
  return out;
}

export function KbStatusBadge({ status }: { status: string }) {
  const t = useTranslations('bo.kb');
  return <StatusBadge status={status} label={t(`status.${status}` as 'status.DRAFT')} />;
}

export function KbVisibilityLabel({ visibility }: { visibility: string }) {
  const t = useTranslations('bo.kb');
  return <>{t(`visibility.${visibility}` as 'visibility.PUBLIC')}</>;
}

export function slugifyClient(input: string): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return s;
}
