/**
 * Feature modules registered in AppModule. Each area owns its folder and exports
 * one Nest module with the file name <area>/<area>.module.ts.
 */
import type { Type } from '@nestjs/common';
import { CrmModule } from './crm/crm.module.js';
import { InvoicingModule } from './invoicing/invoicing.module.js';
import { LicensingModule } from './licensing/licensing.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { WorkersModule } from './workers/workers.module.js';

export const FEATURE_MODULES: Type<unknown>[] = [OrganizationsModule, CrmModule, InvoicingModule, PaymentsModule, LicensingModule, WorkersModule];
