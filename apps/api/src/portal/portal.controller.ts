import { Body, Controller, Get, Header, HttpCode, Inject, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { z } from 'zod';
import { clientIp, type AppRequest, type AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, Public, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { PortalPublicService } from './portal-public.service.js';
import { PortalService } from './portal.service.js';
import { portalInvoiceQuery, portalLoginBody, portalQuoteQuery, portalReplyBody, portalTicketBody, portalTicketQuery, profilePatch, slugParams, statementQuery } from './portal.schemas.js';

const COOKIE = 'refresh_token';

/** Unauthenticated part of the white-label portal: branding for the sign-in page and the customer sign-in itself. */
@ApiTags('Client portal (public)')
@Controller('public/portal')
export class PublicPortalController {
  constructor(
    private readonly pub: PortalPublicService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':slug')
  @Validate({ params: slugParams })
  branding(@Param('slug') slug: string) {
    return this.pub.branding(slug);
  }

  /** Same response shape and cookie as /auth/login, but only succeeds for a CLIENT of THIS organization. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':slug/login')
  @HttpCode(200)
  @Validate({ params: slugParams, body: portalLoginBody })
  async login(@Param('slug') slug: string, @Body() body: z.infer<typeof portalLoginBody>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const result = await this.pub.login(slug, body.email, body.password, { ip: clientIp(req), userAgent: req.headers['user-agent'] });
    res.cookie(COOKIE, result.refreshToken, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/api/auth',
      domain: this.env.COOKIE_DOMAIN || undefined,
      maxAge: this.env.JWT_REFRESH_TTL_DAYS * 86_400_000,
    });
    const { refreshId: _omit, ...rest } = result;
    return rest;
  }
}

/** Signed-in customer area. Guard chain: JWT -> active CLIENT membership -> `portal:*` permission (module CLIENT_PORTAL on) -> row scope by contact. */
@ApiTags('Client portal')
@Controller('portal')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get('me')
  @RequirePermission('portal:access')
  me(@Ctx() ctx: AuthContext) {
    return this.portal.me(ctx);
  }

  @Patch('me')
  @RequirePermission('portal:access')
  @Validate({ body: profilePatch })
  @Audit('portal.profile_update', 'User')
  updateMe(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof profilePatch>) {
    return this.portal.updateMe(ctx, b);
  }

  @Get('dashboard')
  @RequirePermission('portal:access')
  dashboard(@Ctx() ctx: AuthContext) {
    return this.portal.dashboard(ctx);
  }

  // ------------------------------------------------------------------ invoices
  @Get('invoices')
  @RequirePermission('portal:view_invoices')
  @Validate({ query: portalInvoiceQuery })
  invoices(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof portalInvoiceQuery>) {
    return this.portal.listInvoices(ctx, q);
  }

  @Get('invoices/:id')
  @RequirePermission('portal:view_invoices')
  @Validate({ params: idParam })
  invoice(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.portal.getInvoice(ctx, id);
  }

  @Get('invoices/:id/pdf')
  @RequirePermission('portal:view_invoices')
  @Validate({ params: idParam })
  @Header('Content-Type', 'application/pdf')
  async invoicePdf(@Ctx() ctx: AuthContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.portal.invoicePdf(ctx, id);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(buffer);
  }

  // ------------------------------------------------------------------ quotes
  @Get('quotes')
  @RequirePermission('portal:view_orders')
  @Validate({ query: portalQuoteQuery })
  quotes(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof portalQuoteQuery>) {
    return this.portal.listQuotes(ctx, q);
  }

  @Get('quotes/:id')
  @RequirePermission('portal:view_orders')
  @Validate({ params: idParam })
  quote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.portal.getQuote(ctx, id);
  }

  @Post('quotes/:id/accept')
  @HttpCode(200)
  @RequirePermission('portal:view_orders')
  @Validate({ params: idParam })
  @Audit('portal.quote_accept', 'Quote')
  acceptQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.portal.acceptQuote(ctx, id);
  }

  @Post('quotes/:id/decline')
  @HttpCode(200)
  @RequirePermission('portal:view_orders')
  @Validate({ params: idParam })
  @Audit('portal.quote_decline', 'Quote')
  declineQuote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.portal.declineQuote(ctx, id);
  }

  // ------------------------------------------------------------------ statement
  @Get('statement')
  @RequirePermission('portal:view_invoices')
  @Validate({ query: statementQuery })
  statement(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof statementQuery>) {
    return this.portal.statement(ctx, q);
  }

  // ------------------------------------------------------------------ support tickets
  @Get('tickets')
  @RequirePermission('portal:read_tickets')
  @Validate({ query: portalTicketQuery })
  tickets(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof portalTicketQuery>) {
    return this.portal.listTickets(ctx, q);
  }

  @Get('tickets/:id')
  @RequirePermission('portal:read_tickets')
  @Validate({ params: idParam })
  ticket(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.portal.getTicket(ctx, id);
  }

  @Post('tickets')
  @RequirePermission('portal:create_tickets')
  @Validate({ body: portalTicketBody })
  @Audit('portal.ticket_create', 'Ticket')
  createTicket(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof portalTicketBody>) {
    return this.portal.createTicket(ctx, b);
  }

  @Post('tickets/:id/messages')
  @RequirePermission('portal:create_tickets')
  @Validate({ params: idParam, body: portalReplyBody })
  @Audit('portal.ticket_reply', 'Ticket')
  replyTicket(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof portalReplyBody>) {
    return this.portal.replyTicket(ctx, id, b.message);
  }
}
