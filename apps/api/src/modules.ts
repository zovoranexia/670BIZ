/**
 * Feature modules registered in AppModule. Each area owns its folder and exports
 * one Nest module with the file name <area>/<area>.module.ts.
 */
import type { Type } from '@nestjs/common';
import { CrmModule } from './crm/crm.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { InvoicingModule } from './invoicing/invoicing.module.js';
import { LicensingModule } from './licensing/licensing.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { WorkersModule } from './workers/workers.module.js';
import { HrModule } from './hr/hr.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { MarketingModule } from './marketing/marketing.module.js';
import { PortalModule } from './portal/portal.module.js';
import { PosModule } from './pos/pos.module.js';
import { PurchasingModule } from './purchasing/purchasing.module.js';
import { SupportModule } from './support/support.module.js';
import { WorkModule } from './work/work.module.js';

export const FEATURE_MODULES: Type<unknown>[] = [OrganizationsModule, CrmModule, InvoicingModule, PaymentsModule, LicensingModule, DashboardModule, HrModule, InventoryModule, MarketingModule, PortalModule, PosModule, PurchasingModule, SupportModule, WorkModule, WorkersModule];
