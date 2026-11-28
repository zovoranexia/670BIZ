import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { HostingService } from './hosting.service.js';
import { LicensesService } from './licenses.service.js';
import {
  addonBody, addonPatch, artifactBody, backupBody, hostingPatch, hostingQuery, idParams, instanceBody, instancePatch, issueLicenseBody, licenseActivationParams, licensePatch, licenseQuery, optionalReasonBody,
  orderQuery, planBody, planPatch, priceBody, priceParams, pricePatch, quotePatch, quoteQuery, reasonBody, releaseArtifactParams, releaseBody, releasePatch, releaseQuery,
} from './licensing.schemas.js';
import { CatalogService } from './catalog.service.js';
import { OrdersService } from './orders.service.js';
import { ReleasesService } from './releases.service.js';

/** Back-office for the platform organization: quote requests, orders and issued licenses. */
@ApiTags('Licensing admin')
@Controller('licensing')
export class LicensingAdminController {
  constructor(
    private readonly orders: OrdersService,
    private readonly licenses: LicensesService,
  ) {}

  // ------------------------------------------------------------------ quote requests

  @Get('quote-requests')
  @RequirePermission('quote_request:read')
  @Validate({ query: quoteQuery })
  quotes(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof quoteQuery>) {
    return this.orders.listQuotes(ctx, q);
  }

  @Get('quote-requests/:id')
  @RequirePermission('quote_request:read')
  @Validate({ params: idParams })
  quote(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.getQuote(ctx, id);
  }

  @Patch('quote-requests/:id')
  @RequirePermission('quote_request:manage')
  @Validate({ params: idParams, body: quotePatch })
  @Audit('quote_request.update', 'B2BQuoteRequest')
  updateQuote(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof quotePatch>) {
    return this.orders.updateQuote(ctx, id, b);
  }

  // ------------------------------------------------------------------ orders

  @Get('orders')
  @RequirePermission('license_order:read')
  @Validate({ query: orderQuery })
  listOrders(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof orderQuery>) {
    return this.orders.listOrders(ctx, q);
  }

  @Get('orders/:id')
  @RequirePermission('license_order:read')
  @Validate({ params: idParams })
  order(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.orders.getOrder(ctx, id);
  }

  /** Manually issue the license of a perpetual order (idempotent; `force` skips the paid-invoice check). */
  @Post('orders/:id/issue-license')
  @HttpCode(200)
  @RequirePermission('license:create')
  @Validate({ params: idParams, body: issueLicenseBody })
  @Audit('license.issue_manual', 'LicenseOrder')
  issueLicense(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof issueLicenseBody>) {
    return this.orders.issueLicense(ctx, id, b);
  }

  /** Re-run provisioning for any paid order (idempotent). */
  @Post('orders/:id/provision')
  @HttpCode(200)
  @RequirePermission('license_order:update')
  @Validate({ params: idParams, body: issueLicenseBody })
  @Audit('license_order.provision', 'LicenseOrder')
  provision(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof issueLicenseBody>) {
    return this.orders.provision(ctx, id, b);
  }

  // ------------------------------------------------------------------ licenses

  @Get('licenses')
  @RequirePermission('license:read')
  @Validate({ query: licenseQuery })
  listLicenses(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof licenseQuery>) {
    return this.licenses.list(ctx, q);
  }

  @Get('licenses/:id')
  @RequirePermission('license:read')
  @Validate({ params: idParams })
  license(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.licenses.get(ctx, id);
  }

  @Patch('licenses/:id')
  @RequirePermission('license:update')
  @Validate({ params: idParams, body: licensePatch })
  @Audit('license.update', 'License')
  updateLicense(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof licensePatch>) {
    return this.licenses.update(ctx, id, b);
  }

  @Post('licenses/:id/revoke')
  @HttpCode(200)
  @RequirePermission('license:revoke')
  @Validate({ params: idParams, body: reasonBody })
  @Audit('license.revoke', 'License')
  revoke(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof reasonBody>) {
    return this.licenses.setStatus(ctx, id, 'revoke', b.reason);
  }

  @Post('licenses/:id/suspend')
  @HttpCode(200)
  @RequirePermission('license:revoke')
  @Validate({ params: idParams, body: reasonBody })
  @Audit('license.suspend', 'License')
  suspend(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof reasonBody>) {
    return this.licenses.setStatus(ctx, id, 'suspend', b.reason);
  }

  @Post('licenses/:id/reactivate')
  @HttpCode(200)
  @RequirePermission('license:revoke')
  @Validate({ params: idParams, body: optionalReasonBody })
  @Audit('license.reactivate', 'License')
  reactivate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof optionalReasonBody>) {
    return this.licenses.setStatus(ctx, id, 'reactivate', b.reason);
  }

  @Delete('licenses/:id/activations/:activationId')
  @RequirePermission('license:update')
  @Validate({ params: licenseActivationParams })
  @Audit('license.deactivate_domain', 'License')
  deactivate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('activationId') activationId: string) {
    return this.licenses.adminDeactivate(ctx, id, activationId);
  }
}

@ApiTags('Licensing admin')
@Controller('licensing/releases')
export class ReleasesAdminController {
  constructor(private readonly releases: ReleasesService) {}

  @Get()
  @RequirePermission('release:read')
  @Validate({ query: releaseQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof releaseQuery>) {
    return this.releases.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('release:read')
  @Validate({ params: idParams })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.releases.get(ctx, id);
  }

  @Post()
  @RequirePermission('release:manage')
  @Validate({ body: releaseBody })
  @Audit('release.create', 'Release')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof releaseBody>) {
    return this.releases.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('release:manage')
  @Validate({ params: idParams, body: releasePatch })
  @Audit('release.update', 'Release')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof releasePatch>) {
    return this.releases.update(ctx, id, b);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequirePermission('release:manage')
  @Validate({ params: idParams })
  @Audit('release.publish', 'Release')
  publish(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.releases.publish(ctx, id);
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  @RequirePermission('release:manage')
  @Validate({ params: idParams })
  @Audit('release.unpublish', 'Release')
  unpublish(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.releases.unpublish(ctx, id);
  }

  @Delete(':id')
  @RequirePermission('release:manage')
  @Validate({ params: idParams })
  @Audit('release.delete', 'Release')
  remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.releases.remove(ctx, id);
  }

  @Post(':id/artifacts')
  @RequirePermission('release:manage')
  @Validate({ params: idParams, body: artifactBody })
  @Audit('release.artifact_add', 'Release')
  addArtifact(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof artifactBody>) {
    return this.releases.addArtifact(ctx, id, b);
  }

  @Delete(':id/artifacts/:artifactId')
  @RequirePermission('release:manage')
  @Validate({ params: releaseArtifactParams })
  @Audit('release.artifact_remove', 'Release')
  removeArtifact(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('artifactId') artifactId: string) {
    return this.releases.removeArtifact(ctx, id, artifactId);
  }
}

@ApiTags('Licensing admin')
@Controller('licensing/hosting')
export class HostingAdminController {
  constructor(private readonly hosting: HostingService) {}

  @Get()
  @RequirePermission('hosting:read')
  @Validate({ query: hostingQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof hostingQuery>) {
    return this.hosting.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('hosting:read')
  @Validate({ params: idParams })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hosting.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('hosting:manage')
  @Validate({ params: idParams, body: hostingPatch })
  @Audit('hosting.update', 'HostingSubscription')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof hostingPatch>) {
    return this.hosting.update(ctx, id, b);
  }

  @Post(':id/instance')
  @RequirePermission('hosting:manage')
  @Validate({ params: idParams, body: instanceBody })
  @Audit('hosting.instance_create', 'HostingSubscription')
  createInstance(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof instanceBody>) {
    return this.hosting.createInstance(ctx, id, b);
  }

  @Patch(':id/instance')
  @RequirePermission('hosting:manage')
  @Validate({ params: idParams, body: instancePatch })
  @Audit('hosting.instance_update', 'HostingSubscription')
  updateInstance(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof instancePatch>) {
    return this.hosting.updateInstance(ctx, id, b);
  }

  @Post(':id/instance/backups')
  @RequirePermission('hosting:manage')
  @Validate({ params: idParams, body: backupBody })
  @Audit('hosting.backup_record', 'HostingSubscription')
  addBackup(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof backupBody>) {
    return this.hosting.addBackup(ctx, id, b);
  }
}

@ApiTags('Licensing admin')
@Controller('licensing/pricing')
export class PricingAdminController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('plans')
  @RequirePermission('pricing_plan:read')
  plans(@Ctx() ctx: AuthContext) {
    return this.catalog.listPlans(ctx);
  }

  @Post('plans')
  @RequirePermission('pricing_plan:manage')
  @Validate({ body: planBody })
  @Audit('pricing_plan.create', 'PricingPlan')
  createPlan(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof planBody>) {
    return this.catalog.createPlan(ctx, b);
  }

  @Patch('plans/:id')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: idParams, body: planPatch })
  @Audit('pricing_plan.update', 'PricingPlan')
  updatePlan(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof planPatch>) {
    return this.catalog.updatePlan(ctx, id, b);
  }

  @Delete('plans/:id')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: idParams })
  @Audit('pricing_plan.delete', 'PricingPlan')
  deletePlan(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.catalog.deletePlan(ctx, id);
  }

  /** Create or update the price of one kind/currency for the plan. */
  @Post('plans/:id/prices')
  @HttpCode(200)
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: idParams, body: priceBody })
  @Audit('pricing_plan.price_upsert', 'PricingPlan')
  upsertPrice(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof priceBody>) {
    return this.catalog.upsertPrice(ctx, id, b);
  }

  @Patch('prices/:priceId')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: priceParams, body: pricePatch })
  @Audit('pricing_plan.price_update', 'PricingPrice')
  updatePrice(@Ctx() ctx: AuthContext, @Param('priceId') priceId: string, @Body() b: z.infer<typeof pricePatch>) {
    return this.catalog.updatePrice(ctx, priceId, b);
  }

  @Delete('prices/:priceId')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: priceParams })
  @Audit('pricing_plan.price_delete', 'PricingPrice')
  deletePrice(@Ctx() ctx: AuthContext, @Param('priceId') priceId: string) {
    return this.catalog.deletePrice(ctx, priceId);
  }

  @Get('addons')
  @RequirePermission('pricing_plan:read')
  addons(@Ctx() ctx: AuthContext) {
    return this.catalog.listAddons(ctx);
  }

  @Post('addons')
  @RequirePermission('pricing_plan:manage')
  @Validate({ body: addonBody })
  @Audit('pricing_addon.create', 'PricingAddon')
  createAddon(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof addonBody>) {
    return this.catalog.createAddon(ctx, b);
  }

  @Patch('addons/:id')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: idParams, body: addonPatch })
  @Audit('pricing_addon.update', 'PricingAddon')
  updateAddon(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof addonPatch>) {
    return this.catalog.updateAddon(ctx, id, b);
  }

  @Delete('addons/:id')
  @RequirePermission('pricing_plan:manage')
  @Validate({ params: idParams })
  @Audit('pricing_addon.delete', 'PricingAddon')
  deleteAddon(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.catalog.deleteAddon(ctx, id);
  }
}
