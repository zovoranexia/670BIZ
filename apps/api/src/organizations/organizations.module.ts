import { Module } from '@nestjs/common';
import { ApiKeysService } from './api-keys.service.js';
import { FinanceSettingsController } from './finance-settings.controller.js';
import { FinanceSettingsService } from './finance-settings.service.js';
import { LogsService } from './logs.service.js';
import { MembersService } from './members.service.js';
import { ApiKeysController, LogsController, MembersController, OrganizationController, RolesController, SystemController, WebhooksController } from './organization.controller.js';
import { OrganizationService } from './organization.service.js';
import { RolesService } from './roles.service.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

/** Organization profile + modules, members & invitations, roles, API keys, webhook endpoints, logs and system health. */
@Module({
  controllers: [OrganizationController, MembersController, RolesController, ApiKeysController, WebhooksController, LogsController, SystemController, FinanceSettingsController],
  providers: [OrganizationService, MembersService, RolesService, ApiKeysService, WebhookEndpointsService, LogsService, FinanceSettingsService],
  exports: [OrganizationService, MembersService, RolesService],
})
export class OrganizationsModule {}
