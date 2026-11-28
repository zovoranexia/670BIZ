import { Body, Controller, Get, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { AttendanceService } from './attendance.service.js';
import { attendanceCorrection, attendanceDailyQuery, attendanceExportQuery, attendanceListQuery, attendanceManualCreate, attendanceMonthlyQuery, clockBody, idParam } from './hr.schemas.js';

@ApiTags('HR')
@Controller('hr')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get('me/attendance/today')
  @RequirePermission('attendance:record')
  today(@Ctx() ctx: AuthContext) {
    return this.attendance.state(ctx);
  }

  @Post('attendance/clock-in')
  @RequirePermission('attendance:record')
  @Validate({ body: clockBody })
  @Audit('attendance.clock_in', 'Attendance')
  clockIn(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof clockBody>) {
    return this.attendance.clockIn(ctx, b.notes);
  }

  @Post('attendance/clock-out')
  @RequirePermission('attendance:record')
  @Validate({ body: clockBody })
  @Audit('attendance.clock_out', 'Attendance')
  clockOut(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof clockBody>) {
    return this.attendance.clockOut(ctx, b.notes);
  }

  @Get('attendance')
  @RequirePermission('attendance:read')
  @Validate({ query: attendanceListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof attendanceListQuery>) {
    return this.attendance.list(ctx, q);
  }

  @Get('attendance/daily')
  @RequirePermission('attendance:read')
  @Validate({ query: attendanceDailyQuery })
  daily(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof attendanceDailyQuery>) {
    return this.attendance.daily(ctx, q.date);
  }

  @Get('attendance/monthly')
  @RequirePermission('attendance:read')
  @Validate({ query: attendanceMonthlyQuery })
  monthly(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof attendanceMonthlyQuery>) {
    return this.attendance.monthly(ctx, q.month, q.employeeId);
  }

  @Get('attendance/export')
  @RequirePermission('attendance:manage')
  @Validate({ query: attendanceExportQuery })
  async export(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof attendanceExportQuery>, @Res({ passthrough: true }) res: Response) {
    const { csv, filename } = await this.attendance.exportCsv(ctx, q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(Buffer.from(`﻿${csv}`, 'utf8'));
  }

  @Post('attendance')
  @RequirePermission('attendance:manage')
  @Validate({ body: attendanceManualCreate })
  @Audit('attendance.manual_create', 'Attendance')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof attendanceManualCreate>) {
    return this.attendance.createManual(ctx, b);
  }

  @Patch('attendance/:id')
  @RequirePermission('attendance:manage')
  @Validate({ params: idParam, body: attendanceCorrection })
  @Audit('attendance.correct', 'Attendance')
  correct(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof attendanceCorrection>) {
    return this.attendance.correct(ctx, id, b);
  }
}
