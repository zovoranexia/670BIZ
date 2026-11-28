import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, Public, RequirePermission, Validate } from '../common/decorators.js';
import { KbService } from './kb.service.js';
import { idParams, kbArticleBody, kbArticlePatch, kbArticleQuery, kbCategoryBody, kbCategoryPatch, kbFeedback, kbReorder, orgSlugParams, publicKbArticleQuery, publicKbQuery, slugParams } from './support.schemas.js';

@ApiTags('Knowledge base')
@Controller('support/kb')
export class KbController {
  constructor(private readonly kb: KbService) {}

  // ------------------------------------------------------------------ categories
  @Get('categories')
  @RequirePermission('kb_article:read')
  categories(@Ctx() ctx: AuthContext) {
    return this.kb.categories(ctx);
  }

  @Post('categories')
  @RequirePermission('kb_article:create')
  @Validate({ body: kbCategoryBody })
  @Audit('kb_category.create', 'KbCategory')
  createCategory(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof kbCategoryBody>) {
    return this.kb.createCategory(ctx, b);
  }

  @Post('categories/reorder')
  @HttpCode(200)
  @RequirePermission('kb_article:update')
  @Validate({ body: kbReorder })
  @Audit('kb_category.reorder', 'KbCategory')
  reorder(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof kbReorder>) {
    return this.kb.reorderCategories(ctx, b.ids);
  }

  @Patch('categories/:id')
  @RequirePermission('kb_article:update')
  @Validate({ params: idParams, body: kbCategoryPatch })
  @Audit('kb_category.update', 'KbCategory')
  updateCategory(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof kbCategoryPatch>) {
    return this.kb.updateCategory(ctx, id, b);
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @RequirePermission('kb_article:delete')
  @Validate({ params: idParams })
  @Audit('kb_category.delete', 'KbCategory')
  async deleteCategory(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.kb.removeCategory(ctx, id);
  }

  // ------------------------------------------------------------------ articles
  @Get('articles')
  @RequirePermission('kb_article:read')
  @Validate({ query: kbArticleQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof kbArticleQuery>) {
    return this.kb.list(ctx, q);
  }

  @Get('articles/:id')
  @RequirePermission('kb_article:read')
  @Validate({ params: idParams })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.kb.get(ctx, id);
  }

  @Post('articles')
  @RequirePermission('kb_article:create')
  @Validate({ body: kbArticleBody })
  @Audit('kb_article.create', 'KbArticle')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof kbArticleBody>) {
    return this.kb.create(ctx, b);
  }

  @Patch('articles/:id')
  @RequirePermission('kb_article:update')
  @Validate({ params: idParams, body: kbArticlePatch })
  @Audit('kb_article.update', 'KbArticle')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof kbArticlePatch>) {
    return this.kb.update(ctx, id, b);
  }

  @Delete('articles/:id')
  @HttpCode(204)
  @RequirePermission('kb_article:delete')
  @Validate({ params: idParams })
  @Audit('kb_article.delete', 'KbArticle')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.kb.remove(ctx, id);
  }

  /** A team member read the article (counts towards its view counter). */
  @Post('articles/:id/view')
  @HttpCode(200)
  @RequirePermission('kb_article:read')
  @Validate({ params: idParams })
  view(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.kb.countView(ctx, id);
  }

  /** "Was this helpful?" from a team member. */
  @Post('articles/:id/feedback')
  @HttpCode(200)
  @RequirePermission('kb_article:read')
  @Validate({ params: idParams, body: kbFeedback })
  feedback(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof kbFeedback>) {
    return this.kb.feedback(ctx, id, b.helpful);
  }
}

/**
 * Read-only public view of an organization's help center for the Client Hub and the white-label
 * portal: PUBLISHED articles with PUBLIC visibility only (and not in an internal category), no author,
 * counters or internal ids. Throttled per IP.
 */
@ApiTags('Knowledge base (public)')
@Controller('public/kb')
export class PublicKbController {
  constructor(private readonly kb: KbService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':orgSlug')
  @Validate({ params: orgSlugParams, query: publicKbQuery })
  list(@Param('orgSlug') orgSlug: string, @Query() q: z.infer<typeof publicKbQuery>) {
    return this.kb.publicList(orgSlug, q);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':orgSlug/:slug')
  @Validate({ params: slugParams, query: publicKbArticleQuery })
  article(@Param('orgSlug') orgSlug: string, @Param('slug') slug: string, @Query() q: z.infer<typeof publicKbArticleQuery>) {
    return this.kb.publicGet(orgSlug, slug, q);
  }
}
