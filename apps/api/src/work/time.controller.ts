import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { TimeService } from './time.service.js';
import { idsBody, periodBody, timeEntryCreate, timeEntryPatch, timeListQuery, timerStartBody, weekQuery } from './work.schemas.js';

@ApiTags('Work: time')
@Controller('work')
export class TimeController {
  constructor(private readonly time: TimeService) {}

  @Get('time-entries')
  @RequirePermission('timesheet:read')
  @Validate({ query: timeListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof timeListQuery>) {
    return this.time.list(ctx, q);
  }

  @Get('timesheets/week')
  @RequirePermission('timesheet:read')
  @Validate({ query: weekQuery })
  week(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof weekQuery>) {
    return this.time.week(ctx, q);
  }

  @Post('time-entries')
  @RequirePermission('timesheet:create')
  @Validate({ body: timeEntryCreate })
  @Audit('time_entry.create', 'TimeEntry')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof timeEntryCreate>) {
    return this.time.create(ctx, b);
  }

  // Bulk workflow routes are declared before `:id` routes.
  @Post('time-entries/submit')
  @HttpCode(200)
  @RequirePermission('timesheet:create')
  @Validate({ body: periodBody })
  @Audit('time_entry.submit', 'TimeEntry')
  submit(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof periodBody>) {
    return this.time.submit(ctx, b);
  }

  @Post('time-entries/approve')
  @HttpCode(200)
  @RequirePermission('timesheet:approve')
  @Validate({ body: idsBody })
  @Audit('time_entry.approve', 'TimeEntry')
  approve(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof idsBody>) {
    return this.time.approve(ctx, b.ids);
  }

  @Post('time-entries/reject')
  @HttpCode(200)
  @RequirePermission('timesheet:approve')
  @Validate({ body: idsBody })
  @Audit('time_entry.reject', 'TimeEntry')
  reject(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof idsBody>) {
    return this.time.reject(ctx, b.ids);
  }

  @Patch('time-entries/:id')
  @RequirePermission('timesheet:update')
  @Validate({ params: idParam, body: timeEntryPatch })
  @Audit('time_entry.update', 'TimeEntry')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof timeEntryPatch>) {
    return this.time.update(ctx, id, b);
  }

  @Delete('time-entries/:id')
  @HttpCode(204)
  @RequirePermission('timesheet:update')
  @Validate({ params: idParam })
  @Audit('time_entry.delete', 'TimeEntry')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.time.remove(ctx, id);
  }

  // ------------------------------------------------------------------ timer
  @Get('timer')
  @RequirePermission('timesheet:read')
  timer(@Ctx() ctx: AuthContext) {
    return this.time.timer(ctx);
  }

  @Post('timer/start')
  @RequirePermission('timesheet:create')
  @Validate({ body: timerStartBody })
  @Audit('timer.start', 'TimeEntry')
  start(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof timerStartBody>) {
    return this.time.startTimer(ctx, b);
  }

  @Post('timer/stop')
  @HttpCode(200)
  @RequirePermission('timesheet:create')
  @Audit('timer.stop', 'TimeEntry')
  stop(@Ctx() ctx: AuthContext) {
    return this.time.stopTimer(ctx);
  }

  @Delete('timer')
  @HttpCode(204)
  @RequirePermission('timesheet:create')
  @Audit('timer.discard', 'TimeEntry')
  async discard(@Ctx() ctx: AuthContext) {
    await this.time.discardTimer(ctx);
  }
}
