import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AppRequest, AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { CheckoutService } from './checkout.service.js';
import { ClientHubService } from './client-hub.service.js';
import { activationBody, downloadParams, hubInvoiceQuery, hubLicenseQuery, hubReleaseQuery, hubTicketBody, hubTicketQuery, idParams, licenseActivationParams } from './licensing.schemas.js';

/** Customer area (/client-hub). Row-level scope = the caller's PortalAccess contacts. */
@ApiTags('Client hub')
@Controller('client-hub')
export class ClientHubController {
  constructor(
    private readonly hub: ClientHubService,
    private readonly checkout: CheckoutService,
  ) {}

  @Get('overview')
  @RequirePermission('client_hub:access')
  overview(@Ctx() ctx: AuthContext) {
    return this.hub.overview(ctx);
  }

  // ------------------------------------------------------------------ licenses

  @Get('licenses')
  @RequirePermission('client_hub:view_licenses')
  @Validate({ query: hubLicenseQuery })
  licenses(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof hubLicenseQuery>) {
    return this.hub.listLicenses(ctx, q);
  }

  @Get('licenses/:id')
  @RequirePermission('client_hub:view_licenses')
  @Validate({ params: idParams })
  license(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hub.getLicense(ctx, id);
  }

  @Post('licenses/:id/activations')
  @RequirePermission('client_hub:manage_domains')
  @Validate({ params: idParams, body: activationBody })
  @Audit('license.activate_domain', 'License')
  activate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof activationBody>) {
    return this.hub.activate(ctx, id, b);
  }

  @Delete('licenses/:id/activations/:activationId')
  @RequirePermission('client_hub:manage_domains')
  @Validate({ params: licenseActivationParams })
  @Audit('license.deactivate_domain', 'License')
  deactivate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('activationId') activationId: string) {
    return this.hub.deactivate(ctx, id, activationId);
  }

  /** Start a 12-month updates and support renewal; returns the pay token for /pay/<token>. */
  @Post('licenses/:id/renew')
  @RequirePermission('client_hub:pay_invoices')
  @Validate({ params: idParams })
  @Audit('license.renew_order', 'License')
  renew(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.checkout.renewLicense(ctx, id);
  }

  // ------------------------------------------------------------------ releases

  @Get('releases')
  @RequirePermission('client_hub:download_releases')
  @Validate({ query: hubReleaseQuery })
  releases(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof hubReleaseQuery>) {
    return this.hub.listReleases(ctx, q.licenseId);
  }

  @Get('releases/:releaseId/artifacts/:artifactId/download')
  @RequirePermission('client_hub:download_releases')
  @Validate({ params: downloadParams, query: hubReleaseQuery })
  @Audit('release.download', 'Release')
  async download(
    @Ctx() ctx: AuthContext,
    @Param('releaseId') releaseId: string,
    @Param('artifactId') artifactId: string,
    @Query() q: z.infer<typeof hubReleaseQuery>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const f = await this.hub.prepareDownload(ctx, releaseId, artifactId, q.licenseId, { ip: ctx.ip, userAgent: req.headers['user-agent'] });
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(f.size),
      'Content-Disposition': `attachment; filename="${f.filename.replace(/[^\w.\- ]/g, '_')}"`,
      'X-Checksum-SHA256': f.sha256,
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.stream);
  }

  // ------------------------------------------------------------------ hosting / invoices / tickets

  @Get('hosting')
  @RequirePermission('client_hub:view_hosting')
  hosting(@Ctx() ctx: AuthContext) {
    return this.hub.hosting(ctx);
  }

  @Get('invoices')
  @RequirePermission('client_hub:view_invoices')
  @Validate({ query: hubInvoiceQuery })
  invoices(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof hubInvoiceQuery>) {
    return this.hub.listInvoices(ctx, q);
  }

  @Get('invoices/:id')
  @RequirePermission('client_hub:view_invoices')
  @Validate({ params: idParams })
  invoice(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hub.getInvoice(ctx, id);
  }

  @Get('tickets')
  @RequirePermission('client_hub:read_tickets')
  @Validate({ query: hubTicketQuery })
  tickets(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof hubTicketQuery>) {
    return this.hub.listTickets(ctx, q);
  }

  @Post('tickets')
  @RequirePermission('client_hub:create_tickets')
  @Validate({ body: hubTicketBody })
  @Audit('ticket.create', 'Ticket')
  createTicket(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof hubTicketBody>) {
    return this.hub.createTicket(ctx, b);
  }
}
