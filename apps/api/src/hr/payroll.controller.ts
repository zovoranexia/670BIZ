import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { assignAll, assignmentCreate, assignmentQuery, componentCreate, componentPatch, idParam, payrollSettings, payslipListQuery, runCreate, runListQuery, runPatch, runPay } from './hr.schemas.js';
import { PayrollService } from './payroll.service.js';
import { PayslipPdfService } from './payslip-pdf.service.js';

@ApiTags('Payroll')
@Controller('hr')
export class PayrollController {
  constructor(
    private readonly payroll: PayrollService,
    private readonly pdf: PayslipPdfService,
  ) {}

  // ------------------------------------------------------------------ settings (tax table)
  @Get('settings/payroll')
  @RequirePermission('payroll:read')
  settings(@Ctx() ctx: AuthContext) {
    return this.payroll.getSettings(ctx);
  }

  @Put('settings/payroll')
  @RequirePermission('payroll:approve')
  @Validate({ body: payrollSettings })
  @Audit('payroll.settings', 'Organization')
  saveSettings(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof payrollSettings>) {
    return this.payroll.saveSettings(ctx, b);
  }

  // ------------------------------------------------------------------ components
  @Get('payroll/components')
  @RequirePermission('payroll:read')
  components(@Ctx() ctx: AuthContext) {
    return this.payroll.components(ctx);
  }

  @Post('payroll/components')
  @RequirePermission('payroll:run')
  @Validate({ body: componentCreate })
  @Audit('pay_component.create', 'PayComponent')
  createComponent(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof componentCreate>) {
    return this.payroll.createComponent(ctx, b);
  }

  @Patch('payroll/components/:id')
  @RequirePermission('payroll:run')
  @Validate({ params: idParam, body: componentPatch })
  @Audit('pay_component.update', 'PayComponent')
  updateComponent(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof componentPatch>) {
    return this.payroll.updateComponent(ctx, id, b);
  }

  @Delete('payroll/components/:id')
  @HttpCode(204)
  @RequirePermission('payroll:run')
  @Validate({ params: idParam })
  @Audit('pay_component.delete', 'PayComponent')
  async removeComponent(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.payroll.removeComponent(ctx, id);
  }

  @Post('payroll/components/:id/assign-all')
  @HttpCode(200)
  @RequirePermission('payroll:run')
  @Validate({ params: idParam, body: assignAll })
  @Audit('pay_component.assign_all', 'PayComponent')
  assignAll(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof assignAll>) {
    return this.payroll.assignToAll(ctx, id, b);
  }

  // ------------------------------------------------------------------ assignments
  @Get('payroll/assignments')
  @RequirePermission('payroll:read')
  @Validate({ query: assignmentQuery })
  assignments(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof assignmentQuery>) {
    return this.payroll.assignments(ctx, q);
  }

  @Post('payroll/assignments')
  @RequirePermission('payroll:run')
  @Validate({ body: assignmentCreate })
  @Audit('pay_assignment.create', 'EmployeePayComponent')
  assign(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof assignmentCreate>) {
    return this.payroll.assign(ctx, b);
  }

  @Delete('payroll/assignments/:id')
  @HttpCode(204)
  @RequirePermission('payroll:run')
  @Validate({ params: idParam })
  @Audit('pay_assignment.delete', 'EmployeePayComponent')
  async unassign(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.payroll.unassign(ctx, id);
  }

  // ------------------------------------------------------------------ runs
  @Get('payroll/runs')
  @RequirePermission('payroll:read')
  @Validate({ query: runListQuery })
  runs(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof runListQuery>) {
    return this.payroll.runs(ctx, q);
  }

  @Post('payroll/runs')
  @RequirePermission('payroll:run')
  @Validate({ body: runCreate })
  @Audit('payroll_run.create', 'PayrollRun')
  createRun(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof runCreate>) {
    return this.payroll.createRun(ctx, b);
  }

  @Get('payroll/runs/:id')
  @RequirePermission('payroll:read')
  @Validate({ params: idParam })
  run(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.run(ctx, id);
  }

  @Patch('payroll/runs/:id')
  @RequirePermission('payroll:run')
  @Validate({ params: idParam, body: runPatch })
  @Audit('payroll_run.update', 'PayrollRun')
  updateRun(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof runPatch>) {
    return this.payroll.updateRun(ctx, id, b);
  }

  @Post('payroll/runs/:id/calculate')
  @HttpCode(200)
  @RequirePermission('payroll:run')
  @Validate({ params: idParam })
  @Audit('payroll_run.calculate', 'PayrollRun')
  calculate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.calculate(ctx, id);
  }

  @Post('payroll/runs/:id/approve')
  @HttpCode(200)
  @RequirePermission('payroll:approve')
  @Validate({ params: idParam })
  @Audit('payroll_run.approve', 'PayrollRun')
  approve(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.approve(ctx, id);
  }

  @Post('payroll/runs/:id/post')
  @HttpCode(200)
  @RequirePermission('payroll:approve')
  @Validate({ params: idParam })
  @Audit('payroll_run.post', 'PayrollRun')
  post(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.post(ctx, id);
  }

  @Post('payroll/runs/:id/pay')
  @HttpCode(200)
  @RequirePermission('payroll:approve')
  @Validate({ params: idParam, body: runPay })
  @Audit('payroll_run.pay', 'PayrollRun')
  pay(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof runPay>) {
    return this.payroll.pay(ctx, id, b);
  }

  @Post('payroll/runs/:id/void')
  @HttpCode(200)
  @RequirePermission('payroll:run')
  @Validate({ params: idParam })
  @Audit('payroll_run.void', 'PayrollRun')
  voidRun(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.voidRun(ctx, id);
  }

  // ------------------------------------------------------------------ payslips (HR / payroll staff)
  @Get('payroll/payslips')
  @RequirePermission('payslip:read')
  @Validate({ query: payslipListQuery })
  payslips(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof payslipListQuery>) {
    return this.payroll.payslips(ctx, q);
  }

  @Get('payroll/payslips/:id')
  @RequirePermission('payslip:read')
  @Validate({ params: idParam })
  payslip(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.payslip(ctx, id);
  }

  @Get('payroll/payslips/:id/pdf')
  @RequirePermission('payslip:read')
  @Validate({ params: idParam })
  async payslipPdf(@Ctx() ctx: AuthContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await this.payroll.payslip(ctx, id);
    return this.sendPdf(ctx, id, res);
  }

  // ------------------------------------------------------------------ payslips (self-service: own, finalized only)
  @Get('me/payslips')
  @RequirePermission('payslip:read_own')
  @Validate({ query: payslipListQuery })
  myPayslips(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof payslipListQuery>) {
    return this.payroll.myPayslips(ctx, q);
  }

  @Get('me/payslips/:id')
  @RequirePermission('payslip:read_own')
  @Validate({ params: idParam })
  myPayslip(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.payroll.myPayslip(ctx, id);
  }

  @Get('me/payslips/:id/pdf')
  @RequirePermission('payslip:read_own')
  @Validate({ params: idParam })
  async myPayslipPdf(@Ctx() ctx: AuthContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await this.payroll.myPayslipId(ctx, id); // ownership + finalized check: anything else is a 404
    return this.sendPdf(ctx, id, res);
  }

  private async sendPdf(ctx: AuthContext, id: string, res: Response) {
    const { buffer, filename } = await this.pdf.render(ctx.orgId, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
