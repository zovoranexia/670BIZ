import { Module } from '@nestjs/common';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { HostingAdminController, LicensingAdminController, PricingAdminController, ReleasesAdminController } from './admin.controller.js';
import { CatalogService } from './catalog.service.js';
import { CheckoutService } from './checkout.service.js';
import { ClientHubController } from './client-hub.controller.js';
import { ClientHubService } from './client-hub.service.js';
import { HostingService } from './hosting.service.js';
import { LicensesService } from './licenses.service.js';
import { OrdersService } from './orders.service.js';
import { PlatformService } from './platform.service.js';
import { ProvisioningService } from './provisioning.service.js';
import { PublicLicensingController } from './public.controller.js';
import { ReleasesService } from './releases.service.js';

/**
 * Licensing, managed hosting and the customer Client Hub (Part A). Plans, orders and
 * licenses live in the platform organization; orders are paid through the normal
 * invoice + pay-link + gateway flow and provisioned from the `invoice.paid` event.
 */
@Module({
  imports: [InvoicingModule],
  controllers: [PublicLicensingController, ClientHubController, LicensingAdminController, ReleasesAdminController, HostingAdminController, PricingAdminController],
  providers: [PlatformService, CatalogService, CheckoutService, LicensesService, ProvisioningService, OrdersService, ReleasesService, HostingService, ClientHubService],
  exports: [ProvisioningService, LicensesService],
})
export class LicensingModule {}
