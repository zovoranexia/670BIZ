import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam, policyCreate, policyListQuery, policyPatch } from './hr.schemas.js';
import { PoliciesService } from './policies.service.js';

@ApiTags('HR')
@Controller('hr/policies')
export class PoliciesController {
  constructor(private readonly policies: PoliciesService) {}

  @Get()
  @RequirePermission('hr_policy:read')
  @Validate({ query: policyListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof policyListQuery>) {
    return this.policies.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('hr_policy:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.policies.get(ctx, id);
  }

  @Post()
  @RequirePermission('hr_policy:manage')
  @Validate({ body: policyCreate })
  @Audit('hr_policy.create', 'HrPolicy')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof policyCreate>) {
    return this.policies.create(ctx, b);
  }

  @Patch(':id')
  @RequirePermission('hr_policy:manage')
  @Validate({ params: idParam, body: policyPatch })
  @Audit('hr_policy.update', 'HrPolicy')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof policyPatch>) {
    return this.policies.update(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('hr_policy:manage')
  @Validate({ params: idParam })
  @Audit('hr_policy.delete', 'HrPolicy')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.policies.remove(ctx, id);
  }

  @Get(':id/history')
  @RequirePermission('hr_policy:manage')
  @Validate({ params: idParam })
  history(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.policies.history(ctx, id);
  }

  @Get(':id/acknowledgements')
  @RequirePermission('hr_policy:manage')
  @Validate({ params: idParam })
  acknowledgements(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.policies.acknowledgements(ctx, id);
  }

  /** The signed-in employee acknowledges the current version of a published policy. */
  @Post(':id/acknowledge')
  @HttpCode(200)
  @RequirePermission('hr_policy:read')
  @Validate({ params: idParam })
  @Audit('hr_policy.acknowledge', 'HrPolicy')
  acknowledge(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.policies.acknowledge(ctx, id);
  }
}
