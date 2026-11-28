import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { ContactsIoService } from './contacts-io.service.js';
import { boardQuery, convertBody, leadCreate, leadListQuery, leadUpdate, lostBody, moveBody, stageBody, stagePatch, stageReorderBody } from './crm.schemas.js';
import { LeadsService } from './leads.service.js';

const pipelineQuery = z.object({ ownerId: z.string().min(1).max(40).optional() });

@ApiTags('CRM')
@Controller('crm')
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly io: ContactsIoService,
  ) {}

  // ------------------------------------------------------------------ stages
  @Get('lead-stages')
  @RequirePermission('lead:read')
  stages(@Ctx() ctx: AuthContext) {
    return this.leads.stages(ctx);
  }

  @Post('lead-stages')
  @RequirePermission('lead:update')
  @Validate({ body: stageBody })
  @Audit('lead_stage.create', 'LeadStage')
  createStage(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof stageBody>) {
    return this.leads.createStage(ctx, b);
  }

  @Post('lead-stages/reorder')
  @HttpCode(200)
  @RequirePermission('lead:update')
  @Validate({ body: stageReorderBody })
  @Audit('lead_stage.reorder', 'LeadStage')
  reorderStages(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof stageReorderBody>) {
    return this.leads.reorderStages(ctx, b.ids);
  }

  @Patch('lead-stages/:id')
  @RequirePermission('lead:update')
  @Validate({ params: idParam, body: stagePatch })
  @Audit('lead_stage.update', 'LeadStage')
  updateStage(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof stagePatch>) {
    return this.leads.updateStage(ctx, id, b);
  }

  @Delete('lead-stages/:id')
  @HttpCode(204)
  @RequirePermission('lead:delete')
  @Validate({ params: idParam })
  @Audit('lead_stage.delete', 'LeadStage')
  async deleteStage(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.leads.removeStage(ctx, id);
  }

  // ------------------------------------------------------------------ pipeline summary
  @Get('pipeline')
  @RequirePermission('lead:read')
  @Validate({ query: pipelineQuery })
  pipeline(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof pipelineQuery>) {
    return this.leads.pipeline(ctx, q.ownerId);
  }

  /** Kanban board: stages with totals and their leads in one request. */
  @Get('leads/board')
  @RequirePermission('lead:read')
  @Validate({ query: boardQuery })
  board(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof boardQuery>) {
    return this.leads.board(ctx, q);
  }

  /** Members who can own leads (the owner picker; user:read is not needed for this). */
  @Get('lead-owners')
  @RequirePermission('lead:read')
  owners(@Ctx() ctx: AuthContext) {
    return this.io.owners(ctx);
  }

  // ------------------------------------------------------------------ leads
  @Get('leads')
  @RequirePermission('lead:read')
  @Validate({ query: leadListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof leadListQuery>) {
    return this.leads.list(ctx, q);
  }

  @Get('leads/:id')
  @RequirePermission('lead:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.leads.get(ctx, id);
  }

  @Post('leads')
  @RequirePermission('lead:create')
  @Validate({ body: leadCreate })
  @Audit('lead.create', 'Lead')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof leadCreate>) {
    return this.leads.create(ctx, b);
  }

  @Patch('leads/:id')
  @RequirePermission('lead:update')
  @Validate({ params: idParam, body: leadUpdate })
  @Audit('lead.update', 'Lead')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof leadUpdate>) {
    return this.leads.update(ctx, id, b);
  }

  @Delete('leads/:id')
  @HttpCode(204)
  @RequirePermission('lead:delete')
  @Validate({ params: idParam })
  @Audit('lead.delete', 'Lead')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.leads.remove(ctx, id);
  }

  @Post('leads/:id/move')
  @HttpCode(200)
  @RequirePermission('lead:update')
  @Validate({ params: idParam, body: moveBody })
  @Audit('lead.move', 'Lead')
  move(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof moveBody>) {
    return this.leads.move(ctx, id, b.stageId);
  }

  @Post('leads/:id/lost')
  @HttpCode(200)
  @RequirePermission('lead:update')
  @Validate({ params: idParam, body: lostBody })
  @Audit('lead.lost', 'Lead')
  lost(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof lostBody>) {
    return this.leads.markLost(ctx, id, b.reason);
  }

  @Post('leads/:id/convert')
  @HttpCode(200)
  @RequirePermission('lead:convert')
  @Validate({ params: idParam, body: convertBody })
  @Audit('lead.convert', 'Lead')
  convert(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof convertBody>) {
    return this.leads.convert(ctx, id, b);
  }
}
