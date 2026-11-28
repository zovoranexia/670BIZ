import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { AttendanceService } from './attendance.service.js';
import { EmployeesService } from './employees.service.js';
import { HrContextService } from './hr-context.service.js';
import { attendanceSettings, departmentCreate, departmentPatch, employeeCreate, employeeListQuery, employeePatch, idParam } from './hr.schemas.js';
import { LeaveService } from './leave.service.js';

@ApiTags('HR')
@Controller('hr')
export class EmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly hr: HrContextService,
    private readonly attendance: AttendanceService,
    private readonly leave: LeaveService,
  ) {}

  // ------------------------------------------------------------------ self-service
  /** The signed-in employee's own record, leave balances and today's attendance state. */
  @Get('me')
  @RequirePermission('attendance:read')
  async me(@Ctx() ctx: AuthContext) {
    const employee = await this.employees.mine(ctx);
    // Pin to the caller's own record: without `employeeId`, holders of leave:approve (HR) would get EVERY employee's balances here.
    const [balances, today] = await Promise.all([this.leave.balances(ctx, { employeeId: (employee as unknown as { id: string }).id }), this.attendance.state(ctx)]);
    return { employee, leaveBalances: balances, attendance: today };
  }

  // ------------------------------------------------------------------ employees
  @Get('employees')
  @RequirePermission('employee:read')
  @Validate({ query: employeeListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof employeeListQuery>) {
    return this.employees.list(ctx, q);
  }

  @Get('employees/options')
  @RequirePermission('employee:read')
  options(@Ctx() ctx: AuthContext) {
    return this.employees.options(ctx);
  }

  @Get('employee-users')
  @RequirePermission('employee:update')
  linkableUsers(@Ctx() ctx: AuthContext) {
    return this.employees.linkableUsers(ctx);
  }

  @Get('employees/:id')
  @RequirePermission('employee:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.employees.get(ctx, id);
  }

  @Post('employees')
  @RequirePermission('employee:create')
  @Validate({ body: employeeCreate })
  @Audit('employee.create', 'Employee')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof employeeCreate>) {
    return this.employees.create(ctx, b);
  }

  @Patch('employees/:id')
  @RequirePermission('employee:update')
  @Validate({ params: idParam, body: employeePatch })
  @Audit('employee.update', 'Employee')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof employeePatch>) {
    return this.employees.update(ctx, id, b);
  }

  @Delete('employees/:id')
  @HttpCode(204)
  @RequirePermission('employee:delete')
  @Validate({ params: idParam })
  @Audit('employee.delete', 'Employee')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.employees.remove(ctx, id);
  }

  // ------------------------------------------------------------------ departments
  @Get('departments')
  @RequirePermission('employee:read')
  departments(@Ctx() ctx: AuthContext) {
    return this.employees.departments(ctx);
  }

  @Post('departments')
  @RequirePermission('employee:update')
  @Validate({ body: departmentCreate })
  @Audit('department.create', 'Department')
  createDepartment(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof departmentCreate>) {
    return this.employees.createDepartment(ctx, b);
  }

  @Patch('departments/:id')
  @RequirePermission('employee:update')
  @Validate({ params: idParam, body: departmentPatch })
  @Audit('department.update', 'Department')
  updateDepartment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof departmentPatch>) {
    return this.employees.updateDepartment(ctx, id, b);
  }

  @Delete('departments/:id')
  @HttpCode(204)
  @RequirePermission('employee:delete')
  @Validate({ params: idParam })
  @Audit('department.delete', 'Department')
  async removeDepartment(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.employees.removeDepartment(ctx, id);
  }

  // ------------------------------------------------------------------ attendance schedule (organization setting)
  @Get('settings/attendance')
  @RequirePermission('attendance:read')
  async attendanceSettings(@Ctx() ctx: AuthContext) {
    const cfg = await this.hr.config(ctx.orgId);
    return { ...cfg.attendance, timezone: cfg.timezone };
  }

  @Put('settings/attendance')
  @RequirePermission('attendance:manage')
  @Validate({ body: attendanceSettings })
  @Audit('hr.attendance_settings', 'Organization')
  async saveAttendanceSettings(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof attendanceSettings>) {
    await this.hr.saveSection(ctx.orgId, 'attendance', b);
    const cfg = await this.hr.config(ctx.orgId);
    return { ...cfg.attendance, timezone: cfg.timezone };
  }
}
