import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { pageQuery } from '../common/pagination.js';
import { CannedRepliesService } from './canned-replies.service.js';
import { DepartmentsService } from './departments.service.js';
import { SlaService } from './sla.service.js';
import { cannedBody, cannedPatch, cannedQuery, cannedRender, departmentBody, departmentPatch, departmentQuery, idParams, slaBody, slaPatch } from './support.schemas.js';

/** Departments, SLA policies and canned replies. */
@ApiTags('Support')
@Controller('support')
export class SupportConfigController {
  constructor(
    private readonly departments: DepartmentsService,
    private readonly sla: SlaService,
    private readonly canned: CannedRepliesService,
  ) {}

  // ------------------------------------------------------------------ departments
  @Get('departments')
  @RequirePermission('support_department:read')
  @Validate({ query: departmentQuery })
  listDepartments(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof departmentQuery>) {
    return this.departments.list(ctx, q);
  }

  @Post('departments')
  @RequirePermission('support_department:manage')
  @Validate({ body: departmentBody })
  @Audit('support_department.create', 'SupportDepartment')
  createDepartment(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof departmentBody>) {
    return this.departments.create(ctx, b);
  }

  @Patch('departments/:id')
  @RequirePermission('support_department:manage')
  @Validate({ params: idParams, body: departmentPatch })
  @Audit('support_department.update', 'SupportDepartment')
  updateDepartment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof departmentPatch>) {
    return this.departments.update(ctx, id, b);
  }

  @Delete('departments/:id')
  @HttpCode(204)
  @RequirePermission('support_department:manage')
  @Validate({ params: idParams })
  @Audit('support_department.delete', 'SupportDepartment')
  async deleteDepartment(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.departments.remove(ctx, id);
  }

  // ------------------------------------------------------------------ SLA policies
  @Get('sla')
  @RequirePermission('sla_policy:read')
  @Validate({ query: pageQuery })
  listSla(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof pageQuery>) {
    return this.sla.list(ctx, q);
  }

  @Post('sla')
  @RequirePermission('sla_policy:manage')
  @Validate({ body: slaBody })
  @Audit('sla_policy.create', 'SlaPolicy')
  createSla(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof slaBody>) {
    return this.sla.create(ctx, b);
  }

  /** Re-evaluates open tickets now (the same pass that runs lazily at most once a minute). */
  @Post('sla/sweep')
  @HttpCode(200)
  @RequirePermission('sla_policy:manage')
  @Audit('sla_policy.sweep', 'SlaPolicy')
  sweep(@Ctx() ctx: AuthContext) {
    return this.sla.sweep(ctx.orgId);
  }

  @Patch('sla/:id')
  @RequirePermission('sla_policy:manage')
  @Validate({ params: idParams, body: slaPatch })
  @Audit('sla_policy.update', 'SlaPolicy')
  updateSla(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof slaPatch>) {
    return this.sla.update(ctx, id, b);
  }

  @Delete('sla/:id')
  @HttpCode(204)
  @RequirePermission('sla_policy:manage')
  @Validate({ params: idParams })
  @Audit('sla_policy.delete', 'SlaPolicy')
  async deleteSla(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.sla.remove(ctx, id);
  }

  // ------------------------------------------------------------------ canned replies
  @Get('canned-replies')
  @RequirePermission('canned_reply:read')
  @Validate({ query: cannedQuery })
  listCanned(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof cannedQuery>) {
    return this.canned.list(ctx, q);
  }

  /** Fills a saved reply or a draft body with ticket / agent values (or sample values when no ticket is given). */
  @Post('canned-replies/render')
  @HttpCode(200)
  @RequirePermission('canned_reply:read')
  @Validate({ body: cannedRender })
  renderCanned(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof cannedRender>) {
    return this.canned.render(ctx, b);
  }

  @Post('canned-replies')
  @RequirePermission('canned_reply:manage')
  @Validate({ body: cannedBody })
  @Audit('canned_reply.create', 'CannedReply')
  createCanned(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof cannedBody>) {
    return this.canned.create(ctx, b);
  }

  @Patch('canned-replies/:id')
  @RequirePermission('canned_reply:manage')
  @Validate({ params: idParams, body: cannedPatch })
  @Audit('canned_reply.update', 'CannedReply')
  updateCanned(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof cannedPatch>) {
    return this.canned.update(ctx, id, b);
  }

  @Delete('canned-replies/:id')
  @HttpCode(204)
  @RequirePermission('canned_reply:manage')
  @Validate({ params: idParams })
  @Audit('canned_reply.delete', 'CannedReply')
  async deleteCanned(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.canned.remove(ctx, id);
  }
}
