import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { calendarQuery, holidayCreate, idParam, leaveAllocate, leaveBalancePatch, leaveBalanceQuery, leaveDecision, leaveReject, leaveRequestCreate, leaveRequestQuery, leaveTypeCreate, leaveTypePatch, leaveWorkingDaysQuery } from './hr.schemas.js';
import { LeaveService } from './leave.service.js';

@ApiTags('HR')
@Controller('hr/leave')
export class LeaveController {
  constructor(private readonly leave: LeaveService) {}

  // ------------------------------------------------------------------ types
  @Get('types')
  @RequirePermission('leave:read')
  types(@Ctx() ctx: AuthContext) {
    return this.leave.types(ctx);
  }

  @Post('types')
  @RequirePermission('leave:manage_types')
  @Validate({ body: leaveTypeCreate })
  @Audit('leave_type.create', 'LeaveType')
  createType(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof leaveTypeCreate>) {
    return this.leave.createType(ctx, b);
  }

  @Patch('types/:id')
  @RequirePermission('leave:manage_types')
  @Validate({ params: idParam, body: leaveTypePatch })
  @Audit('leave_type.update', 'LeaveType')
  updateType(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof leaveTypePatch>) {
    return this.leave.updateType(ctx, id, b);
  }

  @Delete('types/:id')
  @HttpCode(204)
  @RequirePermission('leave:manage_types')
  @Validate({ params: idParam })
  @Audit('leave_type.delete', 'LeaveType')
  async removeType(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.leave.removeType(ctx, id);
  }

  // ------------------------------------------------------------------ holidays
  @Get('holidays')
  @RequirePermission('leave:read')
  holidays(@Ctx() ctx: AuthContext, @Query('year') year?: string) {
    return this.leave.holidays(ctx, year && /^\d{4}$/.test(year) ? Number(year) : undefined);
  }

  @Post('holidays')
  @RequirePermission('leave:manage_types')
  @Validate({ body: holidayCreate })
  @Audit('holiday.create', 'Holiday')
  createHoliday(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof holidayCreate>) {
    return this.leave.createHoliday(ctx, b);
  }

  @Delete('holidays/:id')
  @HttpCode(204)
  @RequirePermission('leave:manage_types')
  @Validate({ params: idParam })
  @Audit('holiday.delete', 'Holiday')
  async removeHoliday(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.leave.removeHoliday(ctx, id);
  }

  /** Preview of the working-day count for a date range (weekends and public holidays skipped). */
  @Get('working-days')
  @RequirePermission('leave:read')
  @Validate({ query: leaveWorkingDaysQuery })
  async workingDays(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof leaveWorkingDaysQuery>) {
    const r = await this.leave.workingDays(ctx.orgId, q.startDate, q.endDate, q.isHalfDay ?? false);
    return { days: r.days.toFixed(2), holidays: r.holidays };
  }

  // ------------------------------------------------------------------ balances
  @Get('balances')
  @RequirePermission('leave:read')
  @Validate({ query: leaveBalanceQuery })
  balances(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof leaveBalanceQuery>) {
    return this.leave.balances(ctx, q);
  }

  @Post('balances/allocate')
  @RequirePermission('leave:manage_types')
  @Validate({ body: leaveAllocate })
  @Audit('leave_balance.allocate', 'LeaveBalance')
  allocate(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof leaveAllocate>) {
    return this.leave.allocate(ctx, b);
  }

  @Patch('balances/:id')
  @RequirePermission('leave:manage_types')
  @Validate({ params: idParam, body: leaveBalancePatch })
  @Audit('leave_balance.adjust', 'LeaveBalance')
  adjust(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof leaveBalancePatch>) {
    return this.leave.adjustBalance(ctx, id, b);
  }

  // ------------------------------------------------------------------ requests
  @Get('requests')
  @RequirePermission('leave:read')
  @Validate({ query: leaveRequestQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof leaveRequestQuery>) {
    return this.leave.list(ctx, q);
  }

  @Get('calendar')
  @RequirePermission('leave:read')
  @Validate({ query: calendarQuery })
  calendar(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof calendarQuery>) {
    return this.leave.calendar(ctx, q.from, q.to);
  }

  @Post('requests')
  @RequirePermission('leave:request')
  @Validate({ body: leaveRequestCreate })
  @Audit('leave.request', 'LeaveRequest')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof leaveRequestCreate>) {
    return this.leave.create(ctx, b);
  }

  // Approve / reject / cancel are declared with `leave:read` and decided in the service: HR (`leave:approve`)
  // or the requester's own manager may act, and nobody may decide their own request.
  @Post('requests/:id/approve')
  @HttpCode(200)
  @RequirePermission('leave:read')
  @Validate({ params: idParam, body: leaveDecision })
  @Audit('leave.approve', 'LeaveRequest')
  approve(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof leaveDecision>) {
    return this.leave.approve(ctx, id, b.note);
  }

  @Post('requests/:id/reject')
  @HttpCode(200)
  @RequirePermission('leave:read')
  @Validate({ params: idParam, body: leaveReject })
  @Audit('leave.reject', 'LeaveRequest')
  reject(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof leaveReject>) {
    return this.leave.reject(ctx, id, b.note);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  @RequirePermission('leave:read')
  @Validate({ params: idParam })
  @Audit('leave.cancel', 'LeaveRequest')
  cancel(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.leave.cancel(ctx, id);
  }
}
