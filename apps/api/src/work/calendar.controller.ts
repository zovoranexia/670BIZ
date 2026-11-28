import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { CalendarService } from './calendar.service.js';
import { calendarQuery, eventCreate, eventPatch } from './work.schemas.js';

@ApiTags('Work: calendar')
@Controller('work/calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  /** Events overlapping [from, to] (org-local dates) plus the task-due and milestone layers the caller may see. */
  @Get()
  @RequirePermission('calendar_event:read')
  @Validate({ query: calendarQuery })
  range(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof calendarQuery>) {
    return this.calendar.range(ctx, q);
  }

  @Post('events')
  @RequirePermission('calendar_event:create')
  @Validate({ body: eventCreate })
  @Audit('calendar_event.create', 'CalendarEvent')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof eventCreate>) {
    return this.calendar.create(ctx, b);
  }

  @Get('events/:id')
  @RequirePermission('calendar_event:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.calendar.get(ctx, id);
  }

  @Patch('events/:id')
  @RequirePermission('calendar_event:update')
  @Validate({ params: idParam, body: eventPatch })
  @Audit('calendar_event.update', 'CalendarEvent')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof eventPatch>) {
    return this.calendar.update(ctx, id, b);
  }

  @Delete('events/:id')
  @HttpCode(204)
  @RequirePermission('calendar_event:delete')
  @Validate({ params: idParam })
  @Audit('calendar_event.delete', 'CalendarEvent')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.calendar.remove(ctx, id);
  }
}
