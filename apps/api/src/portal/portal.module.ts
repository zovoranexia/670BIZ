import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthService } from '../auth/auth.service.js';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { PortalPublicService } from './portal-public.service.js';
import { PortalController, PublicPortalController } from './portal.controller.js';
import { PortalService } from './portal.service.js';

/**
 * Client portal API for /portal/[org] (CLIENT role, row-level by contact).
 * AuthService is provided here as well (it is stateless; its dependencies are all global) so the portal sign-in can reuse the
 * exact credential checks, lockout and token issuing of /auth/login.
 */
@Module({
  imports: [InvoicingModule, AccountingModule],
  controllers: [PublicPortalController, PortalController],
  providers: [PortalService, PortalPublicService, AuthService],
})
export class PortalModule {}
