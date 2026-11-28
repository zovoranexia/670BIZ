import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { ApiKeysService } from './api-keys.service.js';
import { LogsService } from './logs.service.js';
import { MembersService } from './members.service.js';
import { OrganizationService } from './organization.service.js';
import { activityQuery, apiKeyCreate, deliveryEndpointQuery, deliveryQuery, emailLogQuery, inviteBody, jobLogQuery, memberListQuery, memberRoleBody, moduleBody, moduleParams, orgPatch, roleCreate, rolePatch, webhookCreate, webhookPatch } from './org.schemas.js';
import { RolesService } from './roles.service.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

@ApiTags('Organization')
@Controller('organization')
export class OrganizationController {
  constructor(private readonly org: OrganizationService) {}

  @Get()
  @RequirePermission('organization:read')
  get(@Ctx() ctx: AuthContext) {
    return this.org.get(ctx);
  }

  @Patch()
  @RequirePermission('organization:update')
  @Validate({ body: orgPatch })
  @Audit('organization.update', 'Organization')
  update(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof orgPatch>) {
    return this.org.update(ctx, b);
  }

  @Get('modules')
  @RequirePermission('organization:read')
  modules(@Ctx() ctx: AuthContext) {
    return this.org.modules(ctx);
  }

  @Patch('modules/:module')
  @RequirePermission('organization:manage_modules')
  @Validate({ params: moduleParams, body: moduleBody })
  @Audit('organization.module_toggle', 'OrganizationModule')
  setModule(@Ctx() ctx: AuthContext, @Param('module') module: z.infer<typeof moduleParams>['module'], @Body() b: z.infer<typeof moduleBody>) {
    return this.org.setModule(ctx, module, b.enabled);
  }
}

@ApiTags('Members')
@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission('user:read')
  @Validate({ query: memberListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof memberListQuery>) {
    return this.members.list(ctx, q);
  }

  @Post('invite')
  @RequirePermission('user:invite')
  @Validate({ body: inviteBody })
  @Audit('member.invite', 'Membership')
  invite(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof inviteBody>) {
    return this.members.invite(ctx, b);
  }

  @Post(':id/resend-invite')
  @HttpCode(200)
  @RequirePermission('user:invite')
  @Validate({ params: idParam })
  @Audit('member.resend_invite', 'Membership')
  resend(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.members.resend(ctx, id);
  }

  @Patch(':id/role')
  @RequirePermission('user:update')
  @Validate({ params: idParam, body: memberRoleBody })
  @Audit('member.change_role', 'Membership')
  changeRole(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof memberRoleBody>) {
    return this.members.changeRole(ctx, id, b.roleId);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('user:update')
  @Validate({ params: idParam })
  @Audit('member.suspend', 'Membership')
  suspend(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.members.suspend(ctx, id);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('user:update')
  @Validate({ params: idParam })
  @Audit('member.reactivate', 'Membership')
  reactivate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.members.reactivate(ctx, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('user:delete')
  @Validate({ params: idParam })
  @Audit('member.remove', 'Membership')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.members.remove(ctx, id);
  }
}

@ApiTags('Roles')
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('role:read')
  list(@Ctx() ctx: AuthContext) {
    return this.roles.list(ctx);
  }

  @Get(':id')
  @RequirePermission('role:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.roles.get(ctx, id);
  }

  @Post()
  @RequirePermission('role:manage')
  @Validate({ body: roleCreate })
  @Audit('role.create', 'Role')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof roleCreate>) {
    return this.roles.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('role:manage')
  @Validate({ params: idParam, body: rolePatch })
  @Audit('role.update', 'Role')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof rolePatch>) {
    return this.roles.update(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('role:manage')
  @Validate({ params: idParam })
  @Audit('role.delete', 'Role')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.roles.remove(ctx, id);
  }
}

@ApiTags('API keys')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Get()
  @RequirePermission('api_key:read')
  list(@Ctx() ctx: AuthContext) {
    return this.keys.list(ctx);
  }

  /** The secret `key` is in this response ONLY. */
  @Post()
  @RequirePermission('api_key:manage')
  @Validate({ body: apiKeyCreate })
  @Audit('api_key.create', 'ApiKey')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof apiKeyCreate>) {
    return this.keys.create(ctx, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('api_key:manage')
  @Validate({ params: idParam })
  @Audit('api_key.revoke', 'ApiKey')
  async revoke(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.keys.revoke(ctx, id);
  }
}

@ApiTags('Webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly hooks: WebhookEndpointsService) {}

  @Get()
  @RequirePermission('webhook:read')
  list(@Ctx() ctx: AuthContext) {
    return this.hooks.list(ctx);
  }

  // Declared before ':id' so "deliveries" is not read as an endpoint id.
  @Get('deliveries')
  @RequirePermission('webhook:read')
  @Validate({ query: deliveryQuery })
  deliveries(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof deliveryQuery>) {
    return this.hooks.deliveries(ctx, q);
  }

  @Post('deliveries/:id/retry')
  @HttpCode(200)
  @RequirePermission('webhook:manage')
  @Validate({ params: idParam })
  @Audit('webhook.retry_delivery', 'WebhookDelivery')
  retryDelivery(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hooks.retryDelivery(ctx, id);
  }

  @Get(':id')
  @RequirePermission('webhook:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hooks.get(ctx, id);
  }

  @Get(':id/deliveries')
  @RequirePermission('webhook:read')
  @Validate({ params: idParam, query: deliveryEndpointQuery })
  endpointDeliveries(@Ctx() ctx: AuthContext, @Param('id') id: string, @Query() q: z.infer<typeof deliveryEndpointQuery>) {
    return this.hooks.endpointDeliveries(ctx, id, q);
  }

  /** The signing `secret` is in this response ONLY. */
  @Post()
  @RequirePermission('webhook:manage')
  @Validate({ body: webhookCreate })
  @Audit('webhook.create', 'WebhookEndpoint')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof webhookCreate>) {
    return this.hooks.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('webhook:manage')
  @Validate({ params: idParam, body: webhookPatch })
  @Audit('webhook.update', 'WebhookEndpoint')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof webhookPatch>) {
    return this.hooks.update(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('webhook:manage')
  @Validate({ params: idParam })
  @Audit('webhook.delete', 'WebhookEndpoint')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.hooks.remove(ctx, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermission('webhook:manage')
  @Validate({ params: idParam })
  @Audit('webhook.test', 'WebhookEndpoint')
  test(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.hooks.test(ctx, id);
  }
}

@ApiTags('Logs')
@Controller('logs')
export class LogsController {
  constructor(private readonly logs: LogsService) {}

  @Get('activity')
  @RequirePermission('activity_log:read')
  @Validate({ query: activityQuery })
  activity(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof activityQuery>) {
    return this.logs.activity(ctx, q);
  }

  @Get('emails')
  @RequirePermission('email_log:read')
  @Validate({ query: emailLogQuery })
  emails(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof emailLogQuery>) {
    return this.logs.emails(ctx, q);
  }

  @Get('jobs')
  @RequirePermission('job_log:read')
  @Validate({ query: jobLogQuery })
  jobs(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof jobLogQuery>) {
    return this.logs.jobs(ctx, q);
  }
}

@ApiTags('System')
@Controller('system')
export class SystemController {
  constructor(private readonly logs: LogsService) {}

  @Get('health')
  @RequirePermission('system_health:read')
  health(@Ctx() ctx: AuthContext) {
    return this.logs.health(ctx);
  }
}
