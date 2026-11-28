import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { BillingService } from './billing.service.js';
import { ProjectsService } from './projects.service.js';
import { billTimeBody, memberBody, memberParams, memberPatch, milestoneBody, milestonePatch, milestoneParams, projectCreate, projectListQuery, projectPatch, unbilledQuery } from './work.schemas.js';

@ApiTags('Work: projects')
@Controller('work')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly billing: BillingService,
  ) {}

  /** Active members of the organization (assignee / attendee / member pickers). */
  @Get('people')
  @RequirePermission('project:read')
  people(@Ctx() ctx: AuthContext) {
    return this.projects.people(ctx);
  }

  @Get('projects')
  @RequirePermission('project:read')
  @Validate({ query: projectListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof projectListQuery>) {
    return this.projects.list(ctx, q);
  }

  @Post('projects')
  @RequirePermission('project:create')
  @Validate({ body: projectCreate })
  @Audit('project.create', 'Project')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof projectCreate>) {
    return this.projects.create(ctx, b);
  }

  @Get('projects/:id')
  @RequirePermission('project:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.projects.get(ctx, id);
  }

  @Patch('projects/:id')
  @RequirePermission('project:update')
  @Validate({ params: idParam, body: projectPatch })
  @Audit('project.update', 'Project')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof projectPatch>) {
    return this.projects.update(ctx, id, b);
  }

  @Delete('projects/:id')
  @HttpCode(204)
  @RequirePermission('project:delete')
  @Validate({ params: idParam })
  @Audit('project.delete', 'Project')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.projects.remove(ctx, id);
  }

  // ------------------------------------------------------------------ members
  @Post('projects/:id/members')
  @RequirePermission('project:update')
  @Validate({ params: idParam, body: memberBody })
  @Audit('project.member_add', 'Project')
  addMember(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof memberBody>) {
    return this.projects.addMember(ctx, id, b);
  }

  @Patch('projects/:id/members/:userId')
  @RequirePermission('project:update')
  @Validate({ params: memberParams, body: memberPatch })
  @Audit('project.member_update', 'Project')
  updateMember(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('userId') userId: string, @Body() b: z.infer<typeof memberPatch>) {
    return this.projects.updateMember(ctx, id, userId, b);
  }

  @Delete('projects/:id/members/:userId')
  @HttpCode(204)
  @RequirePermission('project:update')
  @Validate({ params: memberParams })
  @Audit('project.member_remove', 'Project')
  async removeMember(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('userId') userId: string) {
    await this.projects.removeMember(ctx, id, userId);
  }

  // ------------------------------------------------------------------ milestones
  @Get('projects/:id/milestones')
  @RequirePermission('project:read')
  @Validate({ params: idParam })
  milestones(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.projects.milestones(ctx, id);
  }

  @Post('projects/:id/milestones')
  @RequirePermission('project:update')
  @Validate({ params: idParam, body: milestoneBody })
  @Audit('milestone.create', 'Milestone')
  createMilestone(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof milestoneBody>) {
    return this.projects.createMilestone(ctx, id, b);
  }

  @Patch('projects/:id/milestones/:milestoneId')
  @RequirePermission('project:update')
  @Validate({ params: milestoneParams, body: milestonePatch })
  @Audit('milestone.update', 'Milestone')
  updateMilestone(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('milestoneId') milestoneId: string, @Body() b: z.infer<typeof milestonePatch>) {
    return this.projects.updateMilestone(ctx, id, milestoneId, b);
  }

  @Delete('projects/:id/milestones/:milestoneId')
  @HttpCode(204)
  @RequirePermission('project:update')
  @Validate({ params: milestoneParams })
  @Audit('milestone.delete', 'Project')
  async removeMilestone(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('milestoneId') milestoneId: string) {
    await this.projects.removeMilestone(ctx, id, milestoneId);
  }

  // ------------------------------------------------------------------ read-only tabs
  @Get('projects/:id/invoices')
  @RequirePermission('project:read', 'invoice:read')
  @Validate({ params: idParam })
  invoices(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.projects.invoices(ctx, id);
  }

  @Get('projects/:id/activity')
  @RequirePermission('project:read')
  @Validate({ params: idParam })
  activity(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.projects.activity(ctx, id);
  }

  // ------------------------------------------------------------------ billing from time
  @Get('projects/:id/unbilled')
  @RequirePermission('timesheet:bill')
  @Validate({ params: idParam, query: unbilledQuery })
  unbilled(@Ctx() ctx: AuthContext, @Param('id') id: string, @Query() q: z.infer<typeof unbilledQuery>) {
    return this.billing.unbilled(ctx, id, q);
  }

  @Post('projects/:id/bill-time')
  @RequirePermission('timesheet:bill', 'invoice:create')
  @Validate({ params: idParam, body: billTimeBody })
  @Audit('timesheet.bill', 'Invoice')
  billTime(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof billTimeBody>) {
    return this.billing.billTime(ctx, id, b);
  }
}
