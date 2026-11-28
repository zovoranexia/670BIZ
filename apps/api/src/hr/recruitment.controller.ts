import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { applicationCreate, applicationListQuery, applicationPatch, hireBody, idParam, interviewCreate, interviewPatch, openingCreate, openingListQuery, openingPatch, stageBody } from './hr.schemas.js';
import { RecruitmentService } from './recruitment.service.js';

@ApiTags('HR')
@Controller('hr/recruitment')
export class RecruitmentController {
  constructor(private readonly recruitment: RecruitmentService) {}

  // ------------------------------------------------------------------ openings
  @Get('openings')
  @RequirePermission('recruitment:read')
  @Validate({ query: openingListQuery })
  openings(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof openingListQuery>) {
    return this.recruitment.openings(ctx, q);
  }

  @Get('openings/:id')
  @RequirePermission('recruitment:read')
  @Validate({ params: idParam })
  opening(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recruitment.opening(ctx, id);
  }

  @Post('openings')
  @RequirePermission('recruitment:manage')
  @Validate({ body: openingCreate })
  @Audit('job_opening.create', 'JobOpening')
  createOpening(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof openingCreate>) {
    return this.recruitment.createOpening(ctx, b);
  }

  @Patch('openings/:id')
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: openingPatch })
  @Audit('job_opening.update', 'JobOpening')
  updateOpening(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof openingPatch>) {
    return this.recruitment.updateOpening(ctx, id, b);
  }

  @Delete('openings/:id')
  @HttpCode(204)
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam })
  @Audit('job_opening.delete', 'JobOpening')
  async removeOpening(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.recruitment.removeOpening(ctx, id);
  }

  // ------------------------------------------------------------------ applications
  @Get('applications')
  @RequirePermission('recruitment:read')
  @Validate({ query: applicationListQuery })
  applications(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof applicationListQuery>) {
    return this.recruitment.applications(ctx, q);
  }

  @Get('applications/:id')
  @RequirePermission('recruitment:read')
  @Validate({ params: idParam })
  application(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.recruitment.application(ctx, id);
  }

  @Post('applications')
  @RequirePermission('recruitment:manage')
  @Validate({ body: applicationCreate })
  @Audit('job_application.create', 'JobApplication')
  createApplication(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof applicationCreate>) {
    return this.recruitment.createApplication(ctx, b);
  }

  @Patch('applications/:id')
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: applicationPatch })
  @Audit('job_application.update', 'JobApplication')
  updateApplication(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof applicationPatch>) {
    return this.recruitment.updateApplication(ctx, id, b);
  }

  @Delete('applications/:id')
  @HttpCode(204)
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam })
  @Audit('job_application.delete', 'JobApplication')
  async removeApplication(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.recruitment.removeApplication(ctx, id);
  }

  @Post('applications/:id/stage')
  @HttpCode(200)
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: stageBody })
  @Audit('job_application.stage', 'JobApplication')
  stage(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof stageBody>) {
    return this.recruitment.setStage(ctx, id, b);
  }

  /** Converts the candidate into an employee record (atomic and idempotent: a repeat returns the same employee). */
  @Post('applications/:id/hire')
  @HttpCode(200)
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: hireBody })
  @Audit('job_application.hire', 'JobApplication')
  hire(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof hireBody>) {
    return this.recruitment.hire(ctx, id, b);
  }

  // ------------------------------------------------------------------ interviews
  @Post('applications/:id/interviews')
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: interviewCreate })
  @Audit('interview.create', 'Interview')
  addInterview(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof interviewCreate>) {
    return this.recruitment.addInterview(ctx, id, b);
  }

  @Patch('interviews/:id')
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam, body: interviewPatch })
  @Audit('interview.update', 'Interview')
  updateInterview(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof interviewPatch>) {
    return this.recruitment.updateInterview(ctx, id, b);
  }

  @Delete('interviews/:id')
  @HttpCode(204)
  @RequirePermission('recruitment:manage')
  @Validate({ params: idParam })
  @Audit('interview.delete', 'Interview')
  async removeInterview(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.recruitment.removeInterview(ctx, id);
  }
}
