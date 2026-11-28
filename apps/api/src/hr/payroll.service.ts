import { Injectable } from '@nestjs/common';
import { Prisma, type Account, type PayComponent, type PayrollRun, type Payslip, type PayslipItem } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, sum, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { countWeekdays, m4, orgToday, ymd, ymdReq } from './hr-common.js';
import { LeaveService } from './leave.service.js';
import { calculatePayslip, type CalcComponent } from './payroll-calc.js';
import type { assignAll, assignmentCreate, assignmentQuery, componentCreate, componentPatch, payrollSettings, payslipListQuery, runCreate, runListQuery, runPatch } from './hr.schemas.js';

const LIVE = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;
const TX_OPTS = { timeout: 60_000, maxWait: 10_000 } as const;

export function componentDto(c: PayComponent & { account?: { id: string; code: string; name: string } | null }) {
  return { id: c.id, name: c.name, code: c.code, type: c.type, calcMethod: c.calcMethod, value: m4(c.value), isTaxable: c.isTaxable, isActive: c.isActive, sortOrder: c.sortOrder, accountId: c.accountId, account: c.account ?? null };
}

export function runDto(r: PayrollRun, extra: Record<string, unknown> = {}) {
  return {
    id: r.id,
    number: r.number,
    name: r.name,
    periodStart: ymdReq(r.periodStart),
    periodEnd: ymdReq(r.periodEnd),
    payDate: ymdReq(r.payDate),
    status: r.status,
    /** Approval locks the run; posting then books it to the ledger; PAID means the net pay left the bank. */
    posted: !!r.journalEntryId,
    currencyCode: r.currencyCode,
    totalGross: m4(r.totalGross),
    totalDeductions: m4(r.totalDeductions),
    totalEmployerCost: m4(r.totalEmployerCost),
    totalNet: m4(r.totalNet),
    bankAccountId: r.bankAccountId,
    approvedById: r.approvedById,
    approvedAt: r.approvedAt,
    paidAt: r.paidAt,
    journalEntryId: r.journalEntryId,
    notes: r.notes,
    createdAt: r.createdAt,
    ...extra,
  };
}

type SlipRow = Payslip & {
  items?: PayslipItem[];
  employee?: { id: string; employeeNo: string; firstName: string; lastName: string; jobTitle: string | null; department?: { name: string } | null };
  run?: { id: string; number: string; name: string; periodStart: Date; periodEnd: Date; payDate: Date; status: string; currencyCode: string };
};
export function payslipDto(p: SlipRow) {
  return {
    id: p.id,
    number: p.number,
    runId: p.runId,
    run: p.run ? { id: p.run.id, number: p.run.number, name: p.run.name, periodStart: ymdReq(p.run.periodStart), periodEnd: ymdReq(p.run.periodEnd), payDate: ymdReq(p.run.payDate), status: p.run.status, currencyCode: p.run.currencyCode } : undefined,
    employeeId: p.employeeId,
    employee: p.employee ? { id: p.employee.id, employeeNo: p.employee.employeeNo, name: `${p.employee.firstName} ${p.employee.lastName}`, jobTitle: p.employee.jobTitle, department: p.employee.department?.name ?? null } : undefined,
    baseSalary: m4(p.baseSalary),
    grossPay: m4(p.grossPay),
    totalDeductions: m4(p.totalDeductions),
    employerContributions: m4(p.employerContributions),
    netPay: m4(p.netPay),
    workedDays: p.workedDays === null ? null : D(p.workedDays).toFixed(2),
    status: p.status,
    paidAt: p.paidAt,
    items: p.items?.map((i) => ({ id: i.id, type: i.type, name: i.name, amount: m4(i.amount), isTaxable: i.isTaxable })),
  };
}

const slipInclude = {
  items: { orderBy: { id: 'asc' as const } },
  employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, jobTitle: true, department: { select: { name: true } } } },
  run: { select: { id: true, number: true, name: true, periodStart: true, periodEnd: true, payDate: true, status: true, currencyCode: true } },
};

@Injectable()
export class PayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly hr: HrContextService,
    private readonly leave: LeaveService,
  ) {}

  // ------------------------------------------------------------------ settings
  async getSettings(ctx: AuthContext) {
    const cfg = await this.hr.config(ctx.orgId);
    return { ...cfg.payroll, currencyCode: cfg.currencyCode, workDays: cfg.attendance.workDays };
  }

  async saveSettings(ctx: AuthContext, b: z.infer<typeof payrollSettings>) {
    const ref = b.incomeTax.liabilityAccount;
    if (ref) {
      const acc = await this.prisma.tenant(ctx.orgId).account.findFirst({ where: { OR: [{ code: ref }, { id: ref }] }, select: { type: true, isActive: true, isPostable: true } });
      if (!acc || acc.type !== 'LIABILITY' || !acc.isActive || !acc.isPostable) throw badRequest('INVALID_ACCOUNT', 'The tax liability account must be an active liability account');
    }
    await this.hr.saveSection(ctx.orgId, 'payroll', b);
    return this.getSettings(ctx);
  }

  // ------------------------------------------------------------------ pay components
  async components(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).payComponent.findMany({ include: { account: { select: { id: true, code: true, name: true } } }, orderBy: [{ isActive: 'desc' }, { type: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }] });
    return rows.map(componentDto);
  }

  private async checkAccount(ctx: AuthContext, accountId: string | null | undefined) {
    if (!accountId) return;
    const acc = await this.prisma.tenant(ctx.orgId).account.findFirst({ where: { id: accountId }, select: { isActive: true, isPostable: true } });
    if (!acc || !acc.isActive || !acc.isPostable) throw badRequest('INVALID_ACCOUNT', 'Choose an active, postable ledger account');
  }

  async createComponent(ctx: AuthContext, b: z.infer<typeof componentCreate>) {
    await this.checkAccount(ctx, b.accountId);
    const row = await this.prisma.tenant(ctx.orgId).payComponent.create({ data: { name: b.name, code: b.code, type: b.type, calcMethod: b.calcMethod, value: b.value, isTaxable: b.isTaxable, isActive: b.isActive, sortOrder: b.sortOrder, accountId: b.accountId ?? null } as never });
    return componentDto(row);
  }

  async updateComponent(ctx: AuthContext, id: string, b: z.infer<typeof componentPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.payComponent.findFirst({ where: { id } });
    if (!cur) throw notFound('Pay component');
    await this.checkAccount(ctx, b.accountId);
    const type = b.type ?? cur.type;
    const method = b.calcMethod ?? cur.calcMethod;
    if (type === 'EARNING' && method === 'PERCENT_OF_GROSS') throw badRequest('INVALID_COMPONENT', 'An earning cannot be a percentage of gross pay');
    if (method !== 'FIXED' && D(b.value ?? cur.value).greaterThan(100)) throw badRequest('INVALID_COMPONENT', 'A percentage cannot exceed 100');
    return componentDto(await db.payComponent.update({ where: { id }, data: b }));
  }

  async removeComponent(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.payComponent.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Pay component');
    const [assigned, used] = await Promise.all([this.prisma.employeePayComponent.count({ where: { componentId: id } }), this.prisma.payslipItem.count({ where: { componentId: id } })]);
    if (assigned || used) throw conflict('COMPONENT_IN_USE', 'This component is assigned to employees or appears on payslips. Deactivate it instead.', { assignments: assigned, payslipLines: used });
    await db.payComponent.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ assignments
  async assignments(ctx: AuthContext, q: z.infer<typeof assignmentQuery>) {
    const rows = await this.prisma.employeePayComponent.findMany({
      where: { employee: { organizationId: ctx.orgId, deletedAt: null }, component: { organizationId: ctx.orgId }, ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.componentId ? { componentId: q.componentId } : {}) },
      include: { component: { select: { id: true, name: true, code: true, type: true, calcMethod: true, value: true } }, employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true } } },
      orderBy: [{ employee: { firstName: 'asc' } }, { effectiveFrom: 'desc' }],
      take: 2000,
    });
    return rows.map((a) => ({
      id: a.id,
      employeeId: a.employeeId,
      employeeName: `${a.employee.firstName} ${a.employee.lastName}`,
      componentId: a.componentId,
      component: { id: a.component.id, name: a.component.name, code: a.component.code, type: a.component.type, calcMethod: a.component.calcMethod, value: m4(a.component.value) },
      valueOverride: a.valueOverride === null ? null : m4(a.valueOverride),
      effectiveFrom: ymdReq(a.effectiveFrom),
      effectiveTo: ymd(a.effectiveTo),
    }));
  }

  async assign(ctx: AuthContext, b: z.infer<typeof assignmentCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const [emp, comp] = await Promise.all([db.employee.findFirst({ where: { id: b.employeeId, deletedAt: null }, select: { id: true } }), db.payComponent.findFirst({ where: { id: b.componentId }, select: { id: true, calcMethod: true } })]);
    if (!emp) throw notFound('Employee');
    if (!comp) throw notFound('Pay component');
    // An override of a percentage component is itself a percentage: 5000% of base would silently pay 50x the salary.
    if (comp.calcMethod !== 'FIXED' && b.valueOverride && D(b.valueOverride).greaterThan(100)) throw badRequest('INVALID_COMPONENT', 'A percentage cannot exceed 100');
    if (b.effectiveTo && b.effectiveTo < b.effectiveFrom) throw badRequest('INVALID_DATES', 'The end date cannot be before the start date');
    const row = await this.prisma.employeePayComponent.create({ data: { employeeId: b.employeeId, componentId: b.componentId, valueOverride: b.valueOverride ?? null, effectiveFrom: toDate(b.effectiveFrom), effectiveTo: b.effectiveTo ? toDate(b.effectiveTo) : null } });
    return { id: row.id };
  }

  async unassign(ctx: AuthContext, id: string) {
    const row = await this.prisma.employeePayComponent.findFirst({ where: { id, employee: { organizationId: ctx.orgId }, component: { organizationId: ctx.orgId } }, select: { id: true } });
    if (!row) throw notFound('Assignment');
    await this.prisma.employeePayComponent.delete({ where: { id } });
  }

  async assignToAll(ctx: AuthContext, componentId: string, b: z.infer<typeof assignAll>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.payComponent.findFirst({ where: { id: componentId }, select: { id: true } }))) throw notFound('Pay component');
    const emps = await db.employee.findMany({ where: { deletedAt: null, status: { in: [...LIVE] } }, select: { id: true } });
    const res = await this.prisma.employeePayComponent.createMany({ data: emps.map((e) => ({ employeeId: e.id, componentId, effectiveFrom: toDate(b.effectiveFrom) })), skipDuplicates: true });
    return { employees: emps.length, created: res.count };
  }

  // ------------------------------------------------------------------ runs: read
  async runs(ctx: AuthContext, q: z.infer<typeof runListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PayrollRunWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}) };
    const [rows, total] = await Promise.all([db.payrollRun.findMany({ where, orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }), db.payrollRun.count({ where })]);
    return paged(rows.map((r) => runDto(r)), total, q);
  }

  async run(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.payrollRun.findFirst({ where: { id }, include: { payslips: { include: { items: { orderBy: { id: 'asc' } }, employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, jobTitle: true, department: { select: { name: true } } } } }, orderBy: { number: 'asc' } } } });
    if (!r) throw notFound('Payroll run');
    const [accrual, payment] = await Promise.all([
      r.journalEntryId ? db.journalEntry.findFirst({ where: { id: r.journalEntryId }, select: { id: true, entryNumber: true } }) : null,
      r.status === 'PAID' ? db.journalEntry.findFirst({ where: { postingKey: `PAYROLL:${id}:PAY` }, select: { id: true, entryNumber: true } }) : null,
    ]);
    const warnings = r.payslips.filter((p) => D(p.netPay).isNegative()).map((p) => ({ code: 'NEGATIVE_NET', employeeId: p.employeeId }));
    return runDto(r, { payslips: r.payslips.map((p) => payslipDto(p)), accrualEntry: accrual, paymentEntry: payment, warnings });
  }

  // ------------------------------------------------------------------ runs: write
  private async validatePeriod(ctx: AuthContext, start: string, end: string, excludeId?: string) {
    if (end < start) throw badRequest('INVALID_PERIOD', 'The period end cannot be before its start');
    const cfg = await this.hr.config(ctx.orgId);
    if (countWeekdays(start, end, cfg.attendance.workDays) < 1) throw badRequest('INVALID_PERIOD', 'The period must contain at least one working day');
    if (Math.round((toDate(end).getTime() - toDate(start).getTime()) / 86_400_000) > 92) throw badRequest('INVALID_PERIOD', 'A pay period cannot exceed 93 days');
    const overlap = await this.prisma.tenant(ctx.orgId).payrollRun.findFirst({ where: { status: { not: 'VOID' }, periodStart: { lte: toDate(end) }, periodEnd: { gte: toDate(start) }, ...(excludeId ? { NOT: { id: excludeId } } : {}) }, select: { number: true } });
    if (overlap) throw conflict('PAYROLL_PERIOD_OVERLAP', `This period overlaps payroll run ${overlap.number}. Void that run first to avoid paying twice.`, { run: overlap.number });
  }

  private async checkBank(ctx: AuthContext, id: string | null | undefined) {
    if (!id) return;
    const bank = await this.prisma.tenant(ctx.orgId).bankAccount.findFirst({ where: { id }, select: { isActive: true, currencyCode: true } });
    if (!bank || !bank.isActive) throw badRequest('INVALID_BANK_ACCOUNT', 'Choose an active bank or cash account');
    const cfg = await this.hr.config(ctx.orgId);
    if (bank.currencyCode !== cfg.currencyCode) throw unprocessable('CURRENCY_MISMATCH', `Payroll is paid in ${cfg.currencyCode} but the bank account is in ${bank.currencyCode}`);
  }

  async createRun(ctx: AuthContext, b: z.infer<typeof runCreate>) {
    await this.validatePeriod(ctx, b.periodStart, b.periodEnd);
    await this.checkBank(ctx, b.bankAccountId);
    if (b.payDate < b.periodStart) throw badRequest('INVALID_PERIOD', 'The pay date cannot be before the period start');
    const cfg = await this.hr.config(ctx.orgId);
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'PAYROLL_RUN');
      const r = await tx.payrollRun.create({ data: { number, name: b.name, periodStart: toDate(b.periodStart), periodEnd: toDate(b.periodEnd), payDate: toDate(b.payDate), currencyCode: cfg.currencyCode, bankAccountId: b.bankAccountId ?? null, notes: b.notes ?? null, createdById: ctx.userId ?? null } as never });
      return r.id;
    });
    return this.run(ctx, id);
  }

  async updateRun(ctx: AuthContext, id: string, b: z.infer<typeof runPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.payrollRun.findFirst({ where: { id } });
    if (!cur) throw notFound('Payroll run');
    const start = b.periodStart ?? ymdReq(cur.periodStart);
    const end = b.periodEnd ?? ymdReq(cur.periodEnd);
    const periodChanged = start !== ymdReq(cur.periodStart) || end !== ymdReq(cur.periodEnd);
    if (periodChanged) await this.validatePeriod(ctx, start, end, id);
    if ((b.payDate ?? ymdReq(cur.payDate)) < start) throw badRequest('INVALID_PERIOD', 'The pay date cannot be before the period start');
    await this.checkBank(ctx, b.bankAccountId);
    // Conditional update: a run that was approved a moment ago can no longer be edited.
    const done = await db.payrollRun.updateMany({
      where: { id, status: { in: ['DRAFT', 'CALCULATED'] } },
      data: { name: b.name, periodStart: b.periodStart ? toDate(b.periodStart) : undefined, periodEnd: b.periodEnd ? toDate(b.periodEnd) : undefined, payDate: b.payDate ? toDate(b.payDate) : undefined, bankAccountId: b.bankAccountId, notes: b.notes, ...(periodChanged ? { status: 'DRAFT' as const } : {}) },
    });
    if (done.count !== 1) throw conflict('PAYROLL_RUN_LOCKED', 'An approved, posted or paid run can no longer be edited');
    return this.run(ctx, id);
  }

  private async lockRun(tx: TenantTx, orgId: string, id: string) {
    const rows = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ id: string; status: string; journalEntryId: string | null }[]>`SELECT "id","status"::text AS status,"journalEntryId" FROM "PayrollRun" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`;
    if (!rows[0]) throw notFound('Payroll run');
    return rows[0];
  }

  async voidRun(ctx: AuthContext, id: string) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const r = await this.lockRun(tx, ctx.orgId, id);
      if (r.status === 'VOID') return;
      if (r.status !== 'DRAFT' && r.status !== 'CALCULATED') throw conflict('PAYROLL_RUN_LOCKED', 'Only runs that are not yet approved can be voided. Reverse a posted run in the journal.');
      await tx.payrollRun.update({ where: { id }, data: { status: 'VOID' } });
      await tx.payslip.deleteMany({ where: { runId: id } });
    });
    return this.run(ctx, id);
  }

  // ------------------------------------------------------------------ calculate
  /** (Re)builds every payslip of the run. Allowed only while DRAFT or CALCULATED. */
  async calculate(ctx: AuthContext, id: string) {
    const cfg = await this.hr.config(ctx.orgId);
    const skipped: { employeeId: string; reason: string }[] = [];
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const locked = await this.lockRun(tx, ctx.orgId, id);
      if (locked.status !== 'DRAFT' && locked.status !== 'CALCULATED') throw conflict('PAYROLL_RUN_LOCKED', 'The run is approved or closed: its figures can no longer change');
      const run = await tx.payrollRun.findFirstOrThrow({ where: { id } });
      const start = ymdReq(run.periodStart);
      const end = ymdReq(run.periodEnd);

      const employees = await tx.employee.findMany({
        where: { deletedAt: null, hireDate: { lte: run.periodEnd }, OR: [{ status: { in: [...LIVE] } }, { terminationDate: { gte: run.periodStart } }] },
        orderBy: [{ employeeNo: 'asc' }],
      });
      const eligible = employees.filter((e) => {
        if (e.currencyCode !== run.currencyCode) {
          skipped.push({ employeeId: e.id, reason: `Salary currency ${e.currencyCode} differs from the run currency ${run.currencyCode}` });
          return false;
        }
        if (e.terminationDate && e.terminationDate < run.periodStart) return false;
        return true;
      });
      if (eligible.length === 0) throw unprocessable('NO_EMPLOYEES', 'No employees are eligible for this pay period');
      const ids = eligible.map((e) => e.id);

      const holidays = await this.hr.holidays(ctx.orgId, start, end);
      const [assignments, unpaid] = await Promise.all([
        tx.employeePayComponent.findMany({ where: { employeeId: { in: ids }, effectiveFrom: { lte: run.periodEnd }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: run.periodStart } }], component: { isActive: true, organizationId: ctx.orgId } }, include: { component: true }, orderBy: { effectiveFrom: 'asc' } }),
        this.leave.unpaidDays(ctx.orgId, ids, start, end, cfg.attendance.workDays, new Set(holidays.keys())),
      ]);

      const existing = new Map((await tx.payslip.findMany({ where: { runId: id }, select: { id: true, employeeId: true } })).map((p) => [p.employeeId, p.id]));
      let totalGross = ZERO, totalDed = ZERO, totalEr = ZERO, totalNet = ZERO;

      for (const e of eligible) {
        // Latest assignment wins when the same component is assigned twice in the period.
        const picked = new Map<string, CalcComponent>();
        for (const a of assignments.filter((x) => x.employeeId === e.id)) {
          picked.set(a.componentId, { id: a.component.id, name: a.component.name, type: a.component.type, calcMethod: a.component.calcMethod, value: D(a.valueOverride ?? a.component.value), isTaxable: a.component.isTaxable, sortOrder: a.component.sortOrder });
        }
        const calc = calculatePayslip({
          baseSalary: D(e.baseSalary),
          hireDate: ymdReq(e.hireDate),
          terminationDate: ymd(e.terminationDate),
          periodStart: start,
          periodEnd: end,
          workDays: cfg.attendance.workDays,
          unpaidLeaveDays: unpaid.get(e.id) ?? ZERO,
          components: [...picked.values()],
          incomeTax: { enabled: cfg.payroll.incomeTax.enabled, label: cfg.payroll.incomeTax.label, brackets: cfg.payroll.incomeTax.brackets },
        });
        totalGross = totalGross.plus(calc.gross);
        totalDed = totalDed.plus(calc.deductions);
        totalEr = totalEr.plus(calc.employer);
        totalNet = totalNet.plus(calc.net);

        const data = { baseSalary: e.baseSalary, grossPay: calc.gross, totalDeductions: calc.deductions, employerContributions: calc.employer, netPay: calc.net, workedDays: calc.paidDays, status: 'DRAFT' as const };
        let slipId = existing.get(e.id);
        if (slipId) {
          await tx.payslip.update({ where: { id: slipId }, data });
          await tx.payslipItem.deleteMany({ where: { payslipId: slipId } });
          existing.delete(e.id);
        } else {
          const number = await this.numbering.next(tx as never, ctx.orgId, 'PAYSLIP');
          slipId = (await tx.payslip.create({ data: { runId: id, employeeId: e.id, number, ...data } as never })).id;
        }
        await tx.payslipItem.createMany({ data: calc.items.map((i) => ({ payslipId: slipId!, componentId: i.componentId, type: i.type, name: i.name, amount: i.amount, isTaxable: i.isTaxable })) });
      }
      // Employees who left the eligible set since the last calculation lose their payslip.
      if (existing.size) await tx.payslip.deleteMany({ where: { id: { in: [...existing.values()] } } });
      await tx.payrollRun.update({ where: { id }, data: { status: 'CALCULATED', totalGross, totalDeductions: totalDed, totalEmployerCost: totalEr, totalNet } });
    }, TX_OPTS);
    const out = await this.run(ctx, id);
    return { ...out, skipped };
  }

  // ------------------------------------------------------------------ approve / post / pay
  async approve(ctx: AuthContext, id: string) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const r = await this.lockRun(tx, ctx.orgId, id);
      if (r.status === 'APPROVED' || r.status === 'PAID') return; // idempotent
      if (r.status !== 'CALCULATED') throw conflict('PAYROLL_NOT_CALCULATED', 'Calculate the run before approving it');
      const slips = await tx.payslip.findMany({ where: { runId: id }, select: { netPay: true, employeeId: true } });
      if (!slips.length) throw unprocessable('NO_PAYSLIPS', 'The run has no payslips');
      const negative = slips.filter((s) => D(s.netPay).isNegative());
      if (negative.length) throw unprocessable('NEGATIVE_NET_PAY', 'Some employees would receive negative net pay. Adjust their deductions and recalculate.', { employees: negative.map((n) => n.employeeId) });
      await tx.payslip.updateMany({ where: { runId: id }, data: { status: 'FINAL' } });
      await tx.payrollRun.update({ where: { id }, data: { status: 'APPROVED', approvedById: ctx.userId ?? null, approvedAt: new Date() } });
    });
    return this.run(ctx, id);
  }

  /**
   * Books the approved run as ONE balanced journal entry:
   *   Dr payroll expense (earnings) and employer-contribution expense
   *   Cr PAYROLL_PAYABLE (net pay + employer contributions) and each withholding / contribution liability.
   * Idempotent on the posting key: posting twice returns the same entry.
   */
  async post(ctx: AuthContext, id: string) {
    const cfg = await this.hr.config(ctx.orgId);
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const r = await this.lockRun(tx, ctx.orgId, id);
      if (r.status !== 'APPROVED' && r.status !== 'PAID') throw conflict('PAYROLL_NOT_APPROVED', 'Approve the run before posting it to the ledger');
      if (r.journalEntryId) return; // idempotent replay
      const run = await tx.payrollRun.findFirstOrThrow({ where: { id }, include: { payslips: { include: { items: true } } } });
      const comps = new Set(run.payslips.flatMap((p) => p.items.map((i) => i.componentId)).filter((x): x is string => !!x));
      const components = comps.size ? await tx.payComponent.findMany({ where: { id: { in: [...comps] } }, include: { account: true } }) : [];
      const acct = new Map<string, Account | null>(components.map((c) => [c.id, c.account && c.account.isActive && c.account.isPostable ? c.account : null]));

      const dr = new Map<string, Dec>();
      const cr = new Map<string, Dec>();
      const add = (m: Map<string, Dec>, k: string, v: Dec) => m.set(k, (m.get(k) ?? ZERO).plus(v));
      const taxAccount = cfg.payroll.incomeTax.liabilityAccount || 'PAYROLL_PAYABLE';
      let net = ZERO;
      for (const p of run.payslips) {
        net = net.plus(p.netPay);
        for (const i of p.items) {
          const a = i.componentId ? acct.get(i.componentId) : null;
          if (i.type === 'EARNING') add(dr, a?.type === 'EXPENSE' ? a.id : 'PAYROLL_EXPENSE', i.amount);
          else if (i.type === 'DEDUCTION') add(cr, i.componentId ? (a?.type === 'LIABILITY' ? a.id : 'PAYROLL_PAYABLE') : taxAccount, i.amount);
          else {
            add(dr, a?.type === 'EXPENSE' ? a.id : 'PAYROLL_EXPENSE', i.amount);
            add(cr, a?.type === 'LIABILITY' ? a.id : 'PAYROLL_PAYABLE', i.amount);
          }
        }
      }
      add(cr, 'PAYROLL_PAYABLE', net);
      const lines: PostLine[] = [...[...dr].map(([account, debit]) => ({ account, debit, description: `Payroll ${run.number}` })), ...[...cr].map(([account, credit]) => ({ account, credit, description: `Payroll ${run.number}` }))];
      const entry = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: run.periodEnd, memo: `Payroll ${run.number}: ${run.name}`, sourceType: 'PAYROLL', sourceId: id, postingKey: `PAYROLL:${id}:POST`, createdById: ctx.userId, lines });
      await tx.payrollRun.update({ where: { id }, data: { journalEntryId: entry.id } });
    }, TX_OPTS);
    return this.run(ctx, id);
  }

  /** Moves the net pay from PAYROLL_PAYABLE to the bank: Dr PAYROLL_PAYABLE / Cr bank. Idempotent. */
  async pay(ctx: AuthContext, id: string, b: { bankAccountId?: string; date?: string }) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const r = await this.lockRun(tx, ctx.orgId, id);
      if (r.status === 'PAID') return;
      if (r.status !== 'APPROVED') throw conflict('PAYROLL_NOT_APPROVED', 'Only approved runs can be paid');
      if (!r.journalEntryId) throw conflict('PAYROLL_NOT_POSTED', 'Post the run to the ledger before paying it');
      const run = await tx.payrollRun.findFirstOrThrow({ where: { id } });
      const bankId = b.bankAccountId ?? run.bankAccountId;
      const bank = bankId ? await tx.bankAccount.findFirst({ where: { id: bankId } }) : await tx.bankAccount.findFirst({ where: { isDefault: true, isActive: true } });
      if (!bank || !bank.isActive) throw badRequest('NO_BANK_ACCOUNT', 'Choose an active bank or cash account to pay from');
      if (bank.currencyCode !== run.currencyCode) throw unprocessable('CURRENCY_MISMATCH', `The run is in ${run.currencyCode} but the bank account is in ${bank.currencyCode}`);
      const agg = await tx.payslip.aggregate({ where: { runId: id }, _sum: { netPay: true } });
      const net = D(agg._sum.netPay ?? 0);
      const date = toDate(b.date ?? orgToday((await this.hr.config(ctx.orgId)).timezone));
      if (net.greaterThan(0)) {
        await this.ledger.post(asLedgerTx(tx), {
          organizationId: ctx.orgId,
          date,
          memo: `Payroll payment ${run.number}`,
          sourceType: 'PAYROLL',
          sourceId: id,
          postingKey: `PAYROLL:${id}:PAY`,
          createdById: ctx.userId,
          lines: [
            { account: 'PAYROLL_PAYABLE', debit: net, description: `Net pay ${run.number}` },
            { account: bank.accountId, credit: net, description: `Net pay ${run.number}` },
          ],
        });
      }
      await tx.payrollRun.update({ where: { id }, data: { status: 'PAID', paidAt: new Date(), bankAccountId: bank.id } });
      await tx.payslip.updateMany({ where: { runId: id }, data: { status: 'PAID', paidAt: new Date() } });
    }, TX_OPTS);
    return this.run(ctx, id);
  }

  // ------------------------------------------------------------------ payslips
  async payslips(ctx: AuthContext, q: z.infer<typeof payslipListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PayslipWhereInput = {
      ...(q.runId ? { runId: q.runId } : {}),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { employee: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }] } }] } : {}),
    };
    const [rows, total] = await Promise.all([db.payslip.findMany({ where, include: { employee: slipInclude.employee, run: slipInclude.run }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }), db.payslip.count({ where })]);
    return paged(rows.map(payslipDto), total, q);
  }

  async payslip(ctx: AuthContext, id: string, ownerEmployeeId?: string) {
    const p = await this.prisma.tenant(ctx.orgId).payslip.findFirst({
      // Self-service: only the employee's own payslips, and only once the run is approved (never drafts).
      where: { id, ...(ownerEmployeeId ? { employeeId: ownerEmployeeId, status: { in: ['FINAL', 'PAID'] } } : {}) },
      include: slipInclude,
    });
    if (!p) throw notFound('Payslip');
    return payslipDto(p);
  }

  /** The signed-in employee's own finalized payslips. */
  async myPayslips(ctx: AuthContext, q: z.infer<typeof payslipListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const me = await this.hr.requireMe(ctx, db);
    const where: Prisma.PayslipWhereInput = { employeeId: me.id, status: { in: ['FINAL', 'PAID'] } };
    const [rows, total] = await Promise.all([db.payslip.findMany({ where, include: { employee: slipInclude.employee, run: slipInclude.run }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }), db.payslip.count({ where })]);
    return paged(rows.map(payslipDto), total, q);
  }

  async myPayslip(ctx: AuthContext, id: string) {
    const me = await this.hr.requireMe(ctx);
    return this.payslip(ctx, id, me.id);
  }

  async myPayslipId(ctx: AuthContext, id: string): Promise<string> {
    return (await this.myPayslip(ctx, id)).id;
  }
}
