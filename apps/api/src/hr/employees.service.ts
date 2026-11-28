import { Injectable } from '@nestjs/common';
import { Prisma, type Employee } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake, todayStr, toDate } from '../common/pagination.js';
import { NumberingService } from '../common/numbering.service.js';
import { PrismaService, type TenantDb, type TenantTx } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { m4, ymd } from './hr-common.js';
import { SENSITIVE_FIELDS, type departmentCreate, type departmentPatch, type employeeCreate, type employeeListQuery, type employeePatch } from './hr.schemas.js';

type EmployeeRow = Employee & { department?: { id: string; name: string } | null; manager?: { id: string; firstName: string; lastName: string } | null; user?: { id: string; email: string; name: string } | null };
const MASK = '••••';
const SENSITIVE_TEXT = ['nationalId', 'bankAccountNumber', 'taxId', 'socialSecurityNo', 'bankName'] as const;

/**
 * Employee JSON. Compensation and identity fields (salary, bank, national id, tax and social-security numbers)
 * are included only when `showSensitive` is true; otherwise numbers are null and text values are masked,
 * so a client can tell "has a value" from "empty" without learning the value.
 */
export function employeeDto(e: EmployeeRow, showSensitive: boolean) {
  const out: Record<string, unknown> = {
    id: e.id,
    employeeNo: e.employeeNo,
    userId: e.userId,
    user: e.user ?? null,
    firstName: e.firstName,
    lastName: e.lastName,
    name: `${e.firstName} ${e.lastName}`,
    email: e.email,
    phone: e.phone,
    dateOfBirth: ymd(e.dateOfBirth),
    gender: e.gender,
    addressLine1: e.addressLine1,
    city: e.city,
    country: e.country,
    departmentId: e.departmentId,
    department: e.department ?? null,
    jobTitle: e.jobTitle,
    managerId: e.managerId,
    manager: e.manager ? { id: e.manager.id, name: `${e.manager.firstName} ${e.manager.lastName}` } : null,
    employmentType: e.employmentType,
    status: e.status,
    hireDate: ymd(e.hireDate),
    probationEndDate: ymd(e.probationEndDate),
    terminationDate: ymd(e.terminationDate),
    emergencyContact: e.emergencyContact,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    compensationVisible: showSensitive,
    payFrequency: e.payFrequency,
    currencyCode: e.currencyCode,
    baseSalary: showSensitive ? m4(e.baseSalary) : null,
  };
  for (const k of SENSITIVE_TEXT) out[k] = showSensitive ? e[k] : e[k] ? MASK : null;
  return out;
}

const include = {
  department: { select: { id: true, name: true } },
  manager: { select: { id: true, firstName: true, lastName: true } },
  user: { select: { id: true, email: true, name: true } },
} as const;

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly hr: HrContextService,
  ) {}

  // ------------------------------------------------------------------ list / get
  async list(ctx: AuthContext, q: z.infer<typeof employeeListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.EmployeeWhereInput[] = [{ deletedAt: null }];
    if (q.status) and.push({ status: q.status });
    if (q.departmentId) and.push({ departmentId: q.departmentId });
    if (q.managerId) and.push({ managerId: q.managerId });
    if (q.employmentType) and.push({ employmentType: q.employmentType });
    if (q.q) {
      const c = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ firstName: c }, { lastName: c }, { email: c }, { employeeNo: c }, { jobTitle: c }] });
    }
    const where = { AND: and };
    const show = this.hr.canSeeCompensation(ctx);
    const [rows, total] = await Promise.all([
      db.employee.findMany({ where, include, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }], ...skipTake(q) }),
      db.employee.count({ where }),
    ]);
    return paged(rows.map((r) => employeeDto(r, show)), total, q);
  }

  /** Lightweight picker list (id, number, name): no sensitive data, so it is safe for every employee:read holder. */
  async options(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).employee.findMany({
      where: { deletedAt: null },
      select: { id: true, employeeNo: true, firstName: true, lastName: true, status: true, userId: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 1000,
    });
    return rows.map((r) => ({ id: r.id, employeeNo: r.employeeNo, name: `${r.firstName} ${r.lastName}`, status: r.status, hasUser: !!r.userId }));
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const e = await db.employee.findFirst({ where: { id, deletedAt: null }, include });
    if (!e) throw notFound('Employee');
    const reports = await db.employee.findMany({ where: { managerId: id, deletedAt: null }, select: { id: true, employeeNo: true, firstName: true, lastName: true, jobTitle: true, status: true }, orderBy: { firstName: 'asc' } });
    return { ...employeeDto(e, this.hr.canSeeCompensation(ctx)), reports: reports.map((r) => ({ id: r.id, employeeNo: r.employeeNo, name: `${r.firstName} ${r.lastName}`, jobTitle: r.jobTitle, status: r.status })) };
  }

  /** Self-service: the signed-in user's own record, including their own pay details. */
  async mine(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const mine = await this.hr.requireMe(ctx, db);
    const e = await db.employee.findFirstOrThrow({ where: { id: mine.id }, include });
    const reports = await db.employee.findMany({ where: { managerId: e.id, deletedAt: null }, select: { id: true }, take: 1 });
    return { ...employeeDto(e, true), isManager: reports.length > 0 };
  }

  // ------------------------------------------------------------------ validation helpers
  private assertSensitiveAllowed(ctx: AuthContext, body: Record<string, unknown>) {
    if (this.hr.canSeeCompensation(ctx)) return;
    const touched = SENSITIVE_FIELDS.filter((k) => body[k] !== undefined);
    if (touched.length) throw forbidden('COMPENSATION_FORBIDDEN', `Changing ${touched.join(', ')} requires the compensation permission`);
  }

  private async checkRefs(db: TenantDb | TenantTx, ctx: AuthContext, b: { departmentId?: string | null; managerId?: string | null; userId?: string | null }, selfId?: string) {
    if (b.departmentId && !(await db.department.findFirst({ where: { id: b.departmentId }, select: { id: true } }))) throw badRequest('INVALID_DEPARTMENT', 'Department not found');
    if (b.managerId) {
      if (b.managerId === selfId) throw badRequest('INVALID_MANAGER', 'An employee cannot manage themselves');
      if (!(await db.employee.findFirst({ where: { id: b.managerId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_MANAGER', 'Manager not found');
      if (selfId) {
        // Walk up the chain: the new manager must not be (transitively) managed by this employee.
        let cur: string | null = b.managerId;
        for (let i = 0; i < 50 && cur; i++) {
          if (cur === selfId) throw badRequest('MANAGER_CYCLE', 'This would create a reporting loop');
          cur = (await db.employee.findFirst({ where: { id: cur }, select: { managerId: true } }))?.managerId ?? null;
        }
      }
    }
    if (b.userId) {
      const member = await this.prisma.membership.findFirst({ where: { userId: b.userId, organizationId: ctx.orgId, status: 'ACTIVE' }, select: { id: true } });
      if (!member) throw badRequest('INVALID_USER', 'The user must be an active member of this organization');
      const linked = await db.employee.findFirst({ where: { userId: b.userId, ...(selfId ? { NOT: { id: selfId } } : {}) }, select: { id: true } });
      if (linked) throw conflict('USER_ALREADY_LINKED', 'That user account is already linked to another employee');
    }
  }

  private checkTermination(status: string | undefined, terminationDate: string | null | undefined, hireDate?: string) {
    if (terminationDate && hireDate && terminationDate < hireDate) throw badRequest('INVALID_DATES', 'Termination date cannot be before the hire date');
    if (status && (status === 'RESIGNED' || status === 'TERMINATED') && !terminationDate) return todayStr();
    return terminationDate ?? undefined;
  }

  // ------------------------------------------------------------------ write
  async create(ctx: AuthContext, b: z.infer<typeof employeeCreate>) {
    this.assertSensitiveAllowed(ctx, b);
    const db = this.prisma.tenant(ctx.orgId);
    await this.checkRefs(db, ctx, b);
    const cfg = await this.hr.config(ctx.orgId);
    const termination = this.checkTermination(b.status, b.terminationDate, b.hireDate);
    const created = await db.$transaction(async (tx) => {
      const employeeNo = await this.numbering.next(tx as never, ctx.orgId, 'EMPLOYEE');
      return tx.employee.create({
        data: {
          employeeNo,
          userId: b.userId ?? null,
          firstName: b.firstName,
          lastName: b.lastName,
          email: b.email ?? null,
          phone: b.phone ?? null,
          dateOfBirth: b.dateOfBirth ? toDate(b.dateOfBirth) : null,
          gender: b.gender ?? null,
          addressLine1: b.addressLine1 ?? null,
          city: b.city ?? null,
          country: b.country ?? null,
          departmentId: b.departmentId ?? null,
          jobTitle: b.jobTitle ?? null,
          managerId: b.managerId ?? null,
          employmentType: b.employmentType,
          status: b.status,
          hireDate: toDate(b.hireDate),
          probationEndDate: b.probationEndDate ? toDate(b.probationEndDate) : null,
          terminationDate: termination ? toDate(termination) : null,
          emergencyContact: b.emergencyContact ?? Prisma.JsonNull,
          baseSalary: b.baseSalary ?? '0',
          payFrequency: b.payFrequency ?? 'MONTHLY',
          currencyCode: b.currencyCode ?? cfg.currencyCode,
          bankName: b.bankName ?? null,
          bankAccountNumber: b.bankAccountNumber ?? null,
          nationalId: b.nationalId ?? null,
          taxId: b.taxId ?? null,
          socialSecurityNo: b.socialSecurityNo ?? null,
        } as never,
        include,
      });
    });
    return employeeDto(created, this.hr.canSeeCompensation(ctx));
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof employeePatch>) {
    this.assertSensitiveAllowed(ctx, b);
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.employee.findFirst({ where: { id, deletedAt: null } });
    if (!cur) throw notFound('Employee');
    await this.checkRefs(db, ctx, { departmentId: b.departmentId, managerId: b.managerId, userId: b.userId }, id);
    const hire = b.hireDate ?? ymd(cur.hireDate)!;
    const nextStatus = b.status ?? cur.status;
    const termInput = b.terminationDate === undefined ? ymd(cur.terminationDate) : b.terminationDate;
    const termination = this.checkTermination(nextStatus, termInput, hire);
    const active = nextStatus === 'ACTIVE' || nextStatus === 'PROBATION' || nextStatus === 'ON_LEAVE';

    const data: Prisma.EmployeeUncheckedUpdateInput = {};
    const set = <K extends keyof Prisma.EmployeeUncheckedUpdateInput>(k: K, v: Prisma.EmployeeUncheckedUpdateInput[K] | undefined) => {
      if (v !== undefined) data[k] = v;
    };
    set('userId', b.userId);
    set('firstName', b.firstName);
    set('lastName', b.lastName);
    set('email', b.email);
    set('phone', b.phone);
    set('dateOfBirth', b.dateOfBirth === undefined ? undefined : b.dateOfBirth ? toDate(b.dateOfBirth) : null);
    set('gender', b.gender);
    set('addressLine1', b.addressLine1);
    set('city', b.city);
    set('country', b.country);
    set('departmentId', b.departmentId);
    set('jobTitle', b.jobTitle);
    set('managerId', b.managerId);
    set('employmentType', b.employmentType);
    set('status', b.status);
    set('hireDate', b.hireDate ? toDate(b.hireDate) : undefined);
    set('probationEndDate', b.probationEndDate === undefined ? undefined : b.probationEndDate ? toDate(b.probationEndDate) : null);
    set('emergencyContact', b.emergencyContact === undefined ? undefined : (b.emergencyContact ?? Prisma.JsonNull));
    set('baseSalary', b.baseSalary);
    set('payFrequency', b.payFrequency);
    set('currencyCode', b.currencyCode);
    set('bankName', b.bankName);
    set('bankAccountNumber', b.bankAccountNumber);
    set('nationalId', b.nationalId);
    set('taxId', b.taxId);
    set('socialSecurityNo', b.socialSecurityNo);
    if (!active) data.terminationDate = termination ? toDate(termination) : null;
    else if (b.terminationDate !== undefined) data.terminationDate = b.terminationDate ? toDate(b.terminationDate) : null;
    else if (b.status !== undefined && (cur.status === 'RESIGNED' || cur.status === 'TERMINATED')) data.terminationDate = null; // re-activated

    const updated = await db.employee.update({ where: { id }, data, include });
    return employeeDto(updated, this.hr.canSeeCompensation(ctx));
  }

  /** Soft delete: the record (and its payslips) stay for audit; the login link is released. */
  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.employee.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!cur) throw notFound('Employee');
    if (await db.employee.count({ where: { managerId: id, deletedAt: null } })) throw conflict('HAS_REPORTS', 'Reassign this employee\'s direct reports before deleting');
    await db.department.updateMany({ where: { headEmployeeId: id }, data: { headEmployeeId: null } });
    await db.employee.update({ where: { id }, data: { deletedAt: new Date(), userId: null, status: 'TERMINATED', terminationDate: toDate(todayStr()) } });
  }

  /** Active org members not yet linked to an employee (for the "link login" picker). */
  async linkableUsers(ctx: AuthContext) {
    const [members, linked] = await Promise.all([
      this.prisma.membership.findMany({ where: { organizationId: ctx.orgId, status: 'ACTIVE' }, select: { user: { select: { id: true, name: true, email: true } } }, take: 500 }),
      this.prisma.tenant(ctx.orgId).employee.findMany({ where: { userId: { not: null } }, select: { userId: true } }),
    ]);
    const taken = new Set(linked.map((l) => l.userId));
    return members.map((m) => m.user).filter((u) => !taken.has(u.id)).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ------------------------------------------------------------------ departments
  async departments(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [rows, counts] = await Promise.all([
      db.department.findMany({ orderBy: { name: 'asc' } }),
      db.employee.groupBy({ by: ['departmentId'], where: { deletedAt: null, departmentId: { not: null } }, _count: { _all: true } }),
    ]);
    const n = new Map(counts.map((c) => [c.departmentId, c._count._all]));
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const heads = rows.map((r) => r.headEmployeeId).filter((x): x is string => !!x);
    const headRows = heads.length ? await db.employee.findMany({ where: { id: { in: heads } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const hn = new Map(headRows.map((h) => [h.id, `${h.firstName} ${h.lastName}`]));
    return rows.map((r) => ({ ...r, parentName: r.parentId ? (names.get(r.parentId) ?? null) : null, headName: r.headEmployeeId ? (hn.get(r.headEmployeeId) ?? null) : null, employeeCount: n.get(r.id) ?? 0 }));
  }

  private async checkDepartmentRefs(db: TenantDb, b: { parentId?: string | null; headEmployeeId?: string | null }, selfId?: string) {
    if (b.parentId) {
      if (b.parentId === selfId) throw badRequest('INVALID_PARENT', 'A department cannot be its own parent');
      let cur: string | null = b.parentId;
      for (let i = 0; i < 50 && cur; i++) {
        const p: { parentId: string | null } | null = await db.department.findFirst({ where: { id: cur }, select: { parentId: true } });
        if (!p) throw badRequest('INVALID_PARENT', 'Parent department not found');
        if (selfId && p.parentId === selfId) throw badRequest('DEPARTMENT_CYCLE', 'This would create a loop in the department tree');
        cur = p.parentId;
      }
    }
    if (b.headEmployeeId && !(await db.employee.findFirst({ where: { id: b.headEmployeeId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_HEAD', 'Department head not found');
  }

  async createDepartment(ctx: AuthContext, b: z.infer<typeof departmentCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.checkDepartmentRefs(db, b);
    return db.department.create({ data: { name: b.name, code: b.code ?? null, parentId: b.parentId ?? null, headEmployeeId: b.headEmployeeId ?? null } as never });
  }

  async updateDepartment(ctx: AuthContext, id: string, b: z.infer<typeof departmentPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.department.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Department');
    await this.checkDepartmentRefs(db, b, id);
    return db.department.update({ where: { id }, data: { name: b.name, code: b.code, parentId: b.parentId, headEmployeeId: b.headEmployeeId } });
  }

  async removeDepartment(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.department.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Department');
    const [staff, kids, jobs] = await Promise.all([db.employee.count({ where: { departmentId: id, deletedAt: null } }), db.department.count({ where: { parentId: id } }), db.jobOpening.count({ where: { departmentId: id } })]);
    if (staff || kids || jobs) throw conflict('DEPARTMENT_IN_USE', 'Move the employees, sub-departments and job openings out of this department first', { employees: staff, children: kids, openings: jobs });
    await db.department.delete({ where: { id } });
  }
}
