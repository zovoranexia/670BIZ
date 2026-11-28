import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake } from '../common/pagination.js';
import { can } from '../crm/contacts.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { kbArticleQuery, kbCategoryBody, kbCategoryPatch, publicKbArticleQuery, publicKbQuery, KbArticleBody, KbArticlePatch } from './support.schemas.js';

const SORTS = new Set(['title', 'updatedAt', 'publishedAt', 'viewCount']);

export function slugify(input: string): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return s || 'article';
}

const LIST_SELECT = {
  id: true, title: true, slug: true, excerpt: true, locale: true, translationGroupId: true, visibility: true, status: true, tags: true,
  viewCount: true, helpfulYes: true, helpfulNo: true, publishedAt: true, createdAt: true, updatedAt: true, authorId: true, categoryId: true,
  category: { select: { id: true, name: true, slug: true } },
} as const;

@Injectable()
export class KbService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------ categories

  async categories(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [rows, counts] = await Promise.all([
      db.kbCategory.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      db.kbArticle.groupBy({ by: ['categoryId'], _count: { _all: true } }),
    ]);
    const count = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    return rows.map((r) => ({ ...r, articleCount: count.get(r.id) ?? 0 }));
  }

  private async freeCategorySlug(orgId: string, base: string, exceptId?: string): Promise<string> {
    const db = this.prisma.tenant(orgId);
    for (let n = 1; n < 100; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (!(await db.kbCategory.findFirst({ where: { slug: candidate, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true } }))) return candidate;
    }
    throw conflict('SLUG_EXISTS', 'Could not find a free slug');
  }

  private async assertParent(orgId: string, id: string | null | undefined, selfId?: string) {
    if (!id) return;
    const db = this.prisma.tenant(orgId);
    if (!(await db.kbCategory.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Parent category');
    if (!selfId) return;
    // A category cannot become its own ancestor.
    for (let cur: string | null = id, hops = 0; cur && hops < 50; hops++) {
      if (cur === selfId) throw badRequest('CATEGORY_CYCLE', 'A category cannot be placed inside itself');
      cur = (await db.kbCategory.findUnique({ where: { id: cur }, select: { parentId: true } }))?.parentId ?? null;
    }
  }

  async createCategory(ctx: AuthContext, b: z.infer<typeof kbCategoryBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.assertParent(ctx.orgId, b.parentId);
    if (b.slug && (await db.kbCategory.findFirst({ where: { slug: b.slug }, select: { id: true } }))) throw conflict('SLUG_EXISTS', 'A category with this slug already exists');
    const slug = b.slug ?? (await this.freeCategorySlug(ctx.orgId, slugify(b.name)));
    const sortOrder = ((await db.kbCategory.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1;
    return db.kbCategory.create({ data: { ...b, slug, sortOrder } as never });
  }

  async updateCategory(ctx: AuthContext, id: string, b: z.infer<typeof kbCategoryPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.kbCategory.findUnique({ where: { id } });
    if (!cur) throw notFound('Category');
    if (b.parentId !== undefined) await this.assertParent(ctx.orgId, b.parentId, id);
    if (b.slug && b.slug !== cur.slug && (await db.kbCategory.findFirst({ where: { slug: b.slug, NOT: { id } }, select: { id: true } }))) throw conflict('SLUG_EXISTS', 'A category with this slug already exists');
    return db.kbCategory.update({ where: { id }, data: b });
  }

  async reorderCategories(ctx: AuthContext, ids: string[]) {
    const db = this.prisma.tenant(ctx.orgId);
    const unique = [...new Set(ids)];
    const found = await db.kbCategory.findMany({ where: { id: { in: unique } }, select: { id: true } });
    if (found.length !== unique.length) throw notFound('Category');
    await db.$transaction(async (tx) => {
      for (const [index, id] of unique.entries()) await tx.kbCategory.update({ where: { id }, data: { sortOrder: index } });
    });
    return this.categories(ctx);
  }

  async removeCategory(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.kbCategory.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Category');
    const [articles, children] = await Promise.all([db.kbArticle.count({ where: { categoryId: id } }), db.kbCategory.count({ where: { parentId: id } })]);
    if (articles || children) throw conflict('CATEGORY_IN_USE', 'Move or delete the articles and sub-categories first', { articles, children });
    await db.kbCategory.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ articles (back office)

  async list(ctx: AuthContext, q: z.infer<typeof kbArticleQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.KbArticleWhereInput[] = [];
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.status) and.push({ status: q.status });
    if (q.visibility) and.push({ visibility: q.visibility });
    if (q.locale) and.push({ locale: q.locale });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ title: contains }, { excerpt: contains }, { body: contains }, { tags: { has: q.q.toLowerCase() } }] });
    }
    const where = { AND: and };
    const [key, dir] = (q.sort && SORTS.has(q.sort.split(':')[0]!) ? q.sort : 'updatedAt:desc').split(':') as [string, 'asc' | 'desc'];
    const [items, total] = await Promise.all([
      db.kbArticle.findMany({ where, select: LIST_SELECT, orderBy: [{ [key]: dir }, { id: 'desc' }], ...skipTake(q) }),
      db.kbArticle.count({ where }),
    ]);
    return paged(items, total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const a = await db.kbArticle.findUnique({ where: { id }, include: { category: { select: { id: true, name: true, slug: true } } } });
    if (!a) throw notFound('Article');
    const translations = a.translationGroupId ? await db.kbArticle.findMany({ where: { translationGroupId: a.translationGroupId, NOT: { id } }, select: { id: true, locale: true, slug: true, status: true, title: true }, orderBy: { locale: 'asc' } }) : [];
    const author = a.authorId ? await this.prisma.user.findUnique({ where: { id: a.authorId }, select: { id: true, name: true } }) : null;
    return { ...a, author, translations };
  }

  private requirePublish(ctx: AuthContext) {
    if (!can(ctx, 'kb_article:publish')) throw forbidden('MISSING_PERMISSION', 'Missing permission: kb_article:publish');
  }

  private async freeArticleSlug(orgId: string, base: string, locale: string): Promise<string> {
    const db = this.prisma.tenant(orgId);
    for (let n = 1; n < 100; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (!(await db.kbArticle.findFirst({ where: { slug: candidate, locale }, select: { id: true } }))) return candidate;
    }
    throw conflict('SLUG_EXISTS', 'Could not find a free slug');
  }

  async create(ctx: AuthContext, b: KbArticleBody) {
    const db = this.prisma.tenant(ctx.orgId);
    if (b.status !== 'DRAFT') this.requirePublish(ctx);
    if (b.categoryId && !(await db.kbCategory.findUnique({ where: { id: b.categoryId }, select: { id: true } }))) throw notFound('Category');

    let translationGroupId: string | null = null;
    let baseSlug = b.slug;
    if (b.translationOfId) {
      const source = await db.kbArticle.findUnique({ where: { id: b.translationOfId }, select: { id: true, slug: true, translationGroupId: true } });
      if (!source) throw notFound('Article');
      translationGroupId = source.translationGroupId ?? randomUUID();
      const sibling = await db.kbArticle.findFirst({ where: { OR: [{ id: source.id }, { translationGroupId }], locale: b.locale }, select: { id: true } });
      if (sibling) throw conflict('TRANSLATION_EXISTS', `This article already has a ${b.locale} version`);
      if (!source.translationGroupId) await db.kbArticle.update({ where: { id: source.id }, data: { translationGroupId } });
      baseSlug ??= source.slug;
    }

    if (b.slug && (await db.kbArticle.findFirst({ where: { slug: b.slug, locale: b.locale }, select: { id: true } }))) throw conflict('SLUG_EXISTS', 'An article with this slug already exists in this language');
    if (!b.slug && baseSlug && (await db.kbArticle.findFirst({ where: { slug: baseSlug, locale: b.locale }, select: { id: true } }))) baseSlug = undefined;
    const slug = b.slug ?? baseSlug ?? (await this.freeArticleSlug(ctx.orgId, slugify(b.title), b.locale));

    const { translationOfId: _t, ...data } = b;
    return db.kbArticle.create({
      data: { ...data, slug, tags: [...new Set(b.tags.map((t) => t.toLowerCase()))], translationGroupId, authorId: ctx.userId, publishedAt: b.status === 'PUBLISHED' ? new Date() : null } as never,
      select: { id: true, slug: true, locale: true, status: true },
    }).then((r) => this.get(ctx, r.id));
  }

  async update(ctx: AuthContext, id: string, b: KbArticlePatch) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.kbArticle.findUnique({ where: { id } });
    if (!cur) throw notFound('Article');
    if (b.status && b.status !== cur.status) this.requirePublish(ctx);
    // Turning a live article public is a publication too: it must not slip past the publish permission.
    if (b.visibility === 'PUBLIC' && cur.visibility !== 'PUBLIC' && (b.status ?? cur.status) === 'PUBLISHED') this.requirePublish(ctx);
    if (b.categoryId && !(await db.kbCategory.findUnique({ where: { id: b.categoryId }, select: { id: true } }))) throw notFound('Category');
    const slug = b.slug ?? cur.slug;
    const locale = b.locale ?? cur.locale;
    if ((slug !== cur.slug || locale !== cur.locale) && (await db.kbArticle.findFirst({ where: { slug, locale, NOT: { id } }, select: { id: true } }))) throw conflict('SLUG_EXISTS', 'An article with this slug already exists in this language');
    if (locale !== cur.locale && cur.translationGroupId && (await db.kbArticle.findFirst({ where: { translationGroupId: cur.translationGroupId, locale, NOT: { id } }, select: { id: true } }))) {
      throw conflict('TRANSLATION_EXISTS', `This article already has a ${locale} version`);
    }
    const data: Record<string, unknown> = { ...b };
    if (b.tags) data.tags = [...new Set(b.tags.map((t) => t.toLowerCase()))];
    if (b.status === 'PUBLISHED' && !cur.publishedAt) data.publishedAt = new Date();
    await db.kbArticle.update({ where: { id }, data: data as never });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.kbArticle.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Article');
    await db.kbArticle.delete({ where: { id } });
  }

  /** A team member opened the article: count the view. */
  async countView(ctx: AuthContext, id: string) {
    const res = await this.prisma.tenant(ctx.orgId).kbArticle.updateMany({ where: { id }, data: { viewCount: { increment: 1 } } });
    if (res.count === 0) throw notFound('Article');
    return { ok: true };
  }

  async feedback(ctx: AuthContext, id: string, helpful: boolean) {
    const res = await this.prisma.tenant(ctx.orgId).kbArticle.updateMany({ where: { id }, data: helpful ? { helpfulYes: { increment: 1 } } : { helpfulNo: { increment: 1 } } });
    if (res.count === 0) throw notFound('Article');
    const a = await this.prisma.tenant(ctx.orgId).kbArticle.findUnique({ where: { id }, select: { helpfulYes: true, helpfulNo: true } });
    return a!;
  }

  // ------------------------------------------------------------------ public (unauthenticated, read-only)

  private async publicOrg(orgSlug: string) {
    const org = await this.prisma.organization.findFirst({
      where: { slug: orgSlug, status: 'ACTIVE', deletedAt: null, organizationModules: { some: { module: 'KNOWLEDGE_BASE', enabled: true } } },
      select: { id: true, name: true, slug: true },
    });
    if (!org) throw notFound('Knowledge base');
    return org;
  }

  /** Categories that must stay hidden: INTERNAL ones and everything below them. */
  private async hiddenCategoryIds(orgId: string): Promise<string[]> {
    const rows = await this.prisma.tenant(orgId).kbCategory.findMany({ select: { id: true, parentId: true, visibility: true } });
    const hidden = new Set(rows.filter((r) => r.visibility === 'INTERNAL').map((r) => r.id));
    for (let changed = true; changed; ) {
      changed = false;
      for (const r of rows) {
        if (r.parentId && hidden.has(r.parentId) && !hidden.has(r.id)) {
          hidden.add(r.id);
          changed = true;
        }
      }
    }
    return [...hidden];
  }

  private publicWhere(hidden: string[]): Prisma.KbArticleWhereInput {
    return { status: 'PUBLISHED', visibility: 'PUBLIC', ...(hidden.length ? { OR: [{ categoryId: null }, { categoryId: { notIn: hidden } }] } : {}) };
  }

  async publicList(orgSlug: string, q: z.infer<typeof publicKbQuery>) {
    const org = await this.publicOrg(orgSlug);
    const db = this.prisma.tenant(org.id);
    const hidden = await this.hiddenCategoryIds(org.id);
    const and: Prisma.KbArticleWhereInput[] = [this.publicWhere(hidden)];
    if (q.locale) and.push({ locale: q.locale });
    if (q.category) and.push({ category: { slug: q.category } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ title: contains }, { excerpt: contains }, { body: contains }, { tags: { has: q.q.toLowerCase() } }] });
    }
    const where = { AND: and };
    const [rows, total, cats] = await Promise.all([
      db.kbArticle.findMany({
        where,
        select: { slug: true, title: true, excerpt: true, locale: true, tags: true, publishedAt: true, updatedAt: true, category: { select: { name: true, slug: true } } },
        orderBy: [{ category: { sortOrder: 'asc' } }, { title: 'asc' }, { id: 'asc' }],
        ...skipTake(q),
      }),
      db.kbArticle.count({ where }),
      db.kbCategory.findMany({ where: hidden.length ? { visibility: 'PUBLIC', id: { notIn: hidden } } : { visibility: 'PUBLIC' }, select: { name: true, slug: true, description: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    return { organization: { name: org.name, slug: org.slug }, categories: cats, ...paged(rows, total, q) };
  }

  async publicGet(orgSlug: string, slug: string, q: z.infer<typeof publicKbArticleQuery>) {
    const org = await this.publicOrg(orgSlug);
    const db = this.prisma.tenant(org.id);
    const hidden = await this.hiddenCategoryIds(org.id);
    const rows = await db.kbArticle.findMany({
      where: { AND: [this.publicWhere(hidden), { slug }, ...(q.locale ? [{ locale: q.locale }] : [])] },
      select: { id: true, slug: true, title: true, excerpt: true, body: true, locale: true, tags: true, translationGroupId: true, publishedAt: true, updatedAt: true, category: { select: { name: true, slug: true } } },
    });
    const a = rows.find((r) => r.locale === 'en') ?? rows[0];
    if (!a) throw notFound('Article');
    await db.kbArticle.updateMany({ where: { id: a.id }, data: { viewCount: { increment: 1 } } });
    const translations = a.translationGroupId ? await db.kbArticle.findMany({ where: { AND: [this.publicWhere(hidden), { translationGroupId: a.translationGroupId, NOT: { id: a.id } }] }, select: { locale: true, slug: true, title: true }, orderBy: { locale: 'asc' } }) : [];
    const { id: _id, translationGroupId: _g, ...article } = a;
    return { organization: { name: org.name, slug: org.slug }, ...article, translations };
  }
}
