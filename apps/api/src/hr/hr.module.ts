import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AttendanceController } from './attendance.controller.js';
import { AttendanceService } from './attendance.service.js';
import { EmployeesController } from './employees.controller.js';
import { EmployeesService } from './employees.service.js';
import { ExpenseClaimsController } from './expense-claims.controller.js';
import { ExpenseClaimsService } from './expense-claims.service.js';
import { HrContextService } from './hr-context.service.js';
import { LeaveController } from './leave.controller.js';
import { LeaveService } from './leave.service.js';
import { PayrollController } from './payroll.controller.js';
import { PayrollService } from './payroll.service.js';
import { PayslipPdfService } from './payslip-pdf.service.js';
import { PoliciesController } from './policies.controller.js';
import { PoliciesService } from './policies.service.js';
import { RecruitmentController } from './recruitment.controller.js';
import { RecruitmentService } from './recruitment.service.js';

/** Employees, attendance, leave, expense claims, payroll, policies, recruitment. */
@Module({
  imports: [AccountingModule],
  controllers: [EmployeesController, AttendanceController, LeaveController, ExpenseClaimsController, PayrollController, PoliciesController, RecruitmentController],
  providers: [HrContextService, EmployeesService, AttendanceService, LeaveService, ExpenseClaimsService, PayrollService, PayslipPdfService, PoliciesService, RecruitmentService],
  exports: [HrContextService, EmployeesService, LeaveService],
})
export class HrModule {}
