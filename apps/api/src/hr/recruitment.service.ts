import { Injectable } from '@nestjs/common';
import { Prisma, type ApplicationStage, type Interview, type JobApplication, type JobOpening } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { employeeDto } from './employees.service.js';
import { can, m4, ymd } from './hr-common.js';
import type { applicationCreate, applicationListQuery, applicationPatch, hireBody, interviewCreate, interviewPatch, openingCreate, openingListQuery, openingPatch, stageBody } from './hr.schemas.js';

type OpeningRow = JobOpening & { department?: { id: string; name: string } | null; _count?: { applications: number } };
function openingDto(o: OpeningRow) {
  return {
    id: o.id,
    title: o.title,
    departmentId: o.departmentId,
    department: o.department ?? null,
    description: o.description,
    location: o.location,
    employmentType: o.employmentType,
    status: o.status,
    openings: o.openings,
    salaryMin: o.salaryMin === null ? null : m4(o.salaryMin),
    salaryMax: o.salaryMax === null ? null : m4(o.salaryMax),
    currencyCode: o.currencyCode,
    closesAt: ymd(o.closesAt),
    hiringManagerId: o.hiringManagerId,
    applicationCount: o._count?.applications,
    createdAt: o.createdAt,
  };
}

type AppRow = JobApplication & { jobOpening?: { id: string; title: string }; interviews?: (Interview & { interviewer?: { id: string; firstName: string; lastName: string } | null })[] };
function applicationDto(a: AppRow) {
  return {
    id: a.id,
    jobOpeningId: a.jobOpeningId,
    jobOpening: a.jobOpening,
    firstName: a.firstName,
    lastName: a.lastName,
    name: `${a.firstName} ${a.lastName}`,
    email: a.email,
    phone: a.phone,
    coverLetter: a.coverLetter,
    source: a.source,
    stage: a.stage,
    rating: a.rating,
    rejectionReason: a.rejectionReason,
    hiredEmployeeId: a.hiredEmployeeId,
    appliedAt: a.appliedAt,
    stageChangedAt: a.stageChangedAt,
    interviews: a.interviews?.map(interviewDto),
  };
}
function interviewDto(i: Interview & { interviewer?: { id: string; firstName: string; lastName: string } | null }) {
  return { id: i.id, applicationId: i.applicationId, interviewerId: i.interviewerId, interviewerName: i.interviewer ? `${i.interviewer.firstName} ${i.interviewer.lastName}` : null, scheduledAt: i.scheduledAt, mode: i.mode, feedback: i.feedback, score: i.score };
}

@Injectable()
export class RecruitmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly hr: HrContextService,
  ) {}

  // ------------------------------------------------------------------ openings
  async openings(ctx: AuthContext, q: z.infer<typeof openingListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.JobOpeningWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { location: { contains: q.q, mode: 'insensitive' } }] } : {}) };
    const [rows, total] = await Promise.all([
      db.jobOpening.findMany({ where, include: { department: { select: { id: true, name: true } }, _count: { select: { applications: true } } }, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      db.jobOpening.count({ where }),
    ]);
    return paged(rows.map(openingDto), total, q);
  }

  async opening(ctx: AuthContext, id: string) {
    const o = await this.prisma.tenant(ctx.orgId).jobOpening.findFirst({ where: { id }, include: { department: { select: { id: true, name: true } }, _count: { select: { applications: true } } } });
    if (!o) throw notFound('Job opening');
    return openingDto(o);
  }

  private async checkOpening(ctx: AuthContext, b: { departmentId?: string | null; hiringManagerId?: string | null; salaryMin?: string | null; salaryMax?: string | null }) {
    const db = this.prisma.tenant(ctx.orgId);
    if (b.departmentId && !(await db.department.findFirst({ where: { id: b.departmentId }, select: { id: true } }))) throw badRequest('INVALID_DEPARTMENT', 'Department not found');
    if (b.hiringManagerId && !(await db.employee.findFirst({ where: { id: b.hiringManagerId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_MANAGER', 'Hiring manager not found');
    if (b.salaryMin && b.salaryMax && Number(b.salaryMin) > Number(b.salaryMax)) throw badRequest('INVALID_SALARY_RANGE', 'The minimum salary cannot exceed the maximum');
  }

  async createOpening(ctx: AuthContext, b: z.infer<typeof openingCreate>) {
    await this.checkOpening(ctx, b);
    const o = await this.prisma.tenant(ctx.orgId).jobOpening.create({
      data: { title: b.title, departmentId: b.departmentId ?? null, description: b.description ?? null, location: b.location ?? null, employmentType: b.employmentType, status: b.status, openings: b.openings, salaryMin: b.salaryMin ?? null, salaryMax: b.salaryMax ?? null, currencyCode: b.currencyCode ?? null, closesAt: b.closesAt ? toDate(b.closesAt) : null, hiringManagerId: b.hiringManagerId ?? null } as never,
    });
    return openingDto(o);
  }

  async updateOpening(ctx: AuthContext, id: string, b: z.infer<typeof openingPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.jobOpening.findFirst({ where: { id } });
    if (!cur) throw notFound('Job opening');
    await this.checkOpening(ctx, { ...b, salaryMin: b.salaryMin === undefined ? (cur.salaryMin ? m4(cur.salaryMin) : null) : b.salaryMin, salaryMax: b.salaryMax === undefined ? (cur.salaryMax ? m4(cur.salaryMax) : null) : b.salaryMax });
    const o = await db.jobOpening.update({ where: { id }, data: { ...b, closesAt: b.closesAt === undefined ? undefined : b.closesAt ? toDate(b.closesAt) : null } });
    return openingDto(o);
  }

  async removeOpening(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.jobOpening.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Job opening');
    const hired = await db.jobApplication.count({ where: { jobOpeningId: id, hiredEmployeeId: { not: null } } });
    if (hired) throw conflict('OPENING_HAS_HIRES', 'This opening produced a hire. Close it instead of deleting it.');
    await db.jobOpening.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ applications
  async applications(ctx: AuthContext, q: z.infer<typeof applicationListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.JobApplicationWhereInput = {
      ...(q.jobOpeningId ? { jobOpeningId: q.jobOpeningId } : {}),
      ...(q.stage ? { stage: q.stage } : {}),
      ...(q.q ? { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.jobApplication.findMany({ where, include: { jobOpening: { select: { id: true, title: true } } }, orderBy: [{ stageChangedAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      db.jobApplication.count({ where }),
    ]);
    return paged(rows.map(applicationDto), total, q);
  }

  async application(ctx: AuthContext, id: string) {
    const a = await this.prisma.tenant(ctx.orgId).jobApplication.findFirst({ where: { id }, include: { jobOpening: { select: { id: true, title: true } }, interviews: { include: { interviewer: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { scheduledAt: 'asc' } } } });
    if (!a) throw notFound('Application');
    return applicationDto(a);
  }

  async createApplication(ctx: AuthContext, b: z.infer<typeof applicationCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const opening = await db.jobOpening.findFirst({ where: { id: b.jobOpeningId }, select: { id: true, status: true } });
    if (!opening) throw badRequest('INVALID_OPENING', 'Job opening not found');
    if (opening.status === 'CLOSED') throw unprocessable('OPENING_CLOSED', 'This job opening is closed');
    const dup = await db.jobApplication.findFirst({ where: { jobOpeningId: b.jobOpeningId, email: b.email, stage: { notIn: ['REJECTED', 'WITHDRAWN'] } }, select: { id: true } });
    if (dup) throw conflict('DUPLICATE_APPLICATION', 'This candidate already has an active application for the opening');
    const a = await db.jobApplication.create({ data: { jobOpeningId: b.jobOpeningId, firstName: b.firstName, lastName: b.lastName, email: b.email, phone: b.phone ?? null, coverLetter: b.coverLetter ?? null, source: b.source ?? null, rating: b.rating ?? null } as never });
    return applicationDto(a);
  }

  async updateApplication(ctx: AuthContext, id: string, b: z.infer<typeof applicationPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.jobApplication.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Application');
    return applicationDto(await db.jobApplication.update({ where: { id }, data: b }));
  }

  /** Moves a candidate between pipeline stages. HIRED is reachable only through `hire` (which creates the employee). */
  async setStage(ctx: AuthContext, id: string, b: z.infer<typeof stageBody>) {
    if (b.stage === 'HIRED') throw badRequest('USE_HIRE', 'Use the hire action to convert a candidate into an employee');
    const db = this.prisma.tenant(ctx.orgId);
    const a = await db.jobApplication.findFirst({ where: { id }, select: { stage: true, hiredEmployeeId: true } });
    if (!a) throw notFound('Application');
    if (a.hiredEmployeeId || a.stage === 'HIRED') throw conflict('ALREADY_HIRED', 'This candidate has already been hired');
    if (b.stage === 'REJECTED' && !b.rejectionReason) throw badRequest('REJECTION_REASON_REQUIRED', 'Give a reason when rejecting a candidate');
    const done = await db.jobApplication.updateMany({ where: { id, hiredEmployeeId: null, stage: { not: 'HIRED' as ApplicationStage } }, data: { stage: b.stage, stageChangedAt: new Date(), rejectionReason: b.stage === 'REJECTED' ? b.rejectionReason : null } });
    if (done.count !== 1) throw conflict('ALREADY_HIRED', 'This candidate has already been hired');
    return this.application(ctx, id);
  }

  async removeApplication(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const a = await db.jobApplication.findFirst({ where: { id }, select: { hiredEmployeeId: true } });
    if (!a) throw notFound('Application');
    if (a.hiredEmployeeId) throw conflict('ALREADY_HIRED', 'A hired candidate cannot be deleted');
    await db.jobApplication.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ interviews
  async addInterview(ctx: AuthContext, applicationId: string, b: z.infer<typeof interviewCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.jobApplication.findFirst({ where: { id: applicationId }, select: { id: true } }))) throw notFound('Application');
    if (b.interviewerId && !(await db.employee.findFirst({ where: { id: b.interviewerId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_INTERVIEWER', 'Interviewer not found');
    const i = await this.prisma.interview.create({ data: { applicationId, interviewerId: b.interviewerId ?? null, scheduledAt: new Date(b.scheduledAt), mode: b.mode ?? null }, include: { interviewer: { select: { id: true, firstName: true, lastName: true } } } });
    return interviewDto(i);
  }

  async updateInterview(ctx: AuthContext, id: string, b: z.infer<typeof interviewPatch>) {
    const cur = await this.prisma.interview.findFirst({ where: { id, application: { organizationId: ctx.orgId } } });
    if (!cur) throw notFound('Interview');
    if (b.interviewerId && !(await this.prisma.tenant(ctx.orgId).employee.findFirst({ where: { id: b.interviewerId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_INTERVIEWER', 'Interviewer not found');
    const i = await this.prisma.interview.update({
      where: { id },
      data: { interviewerId: b.interviewerId, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : undefined, mode: b.mode, feedback: b.feedback, score: b.score },
      include: { interviewer: { select: { id: true, firstName: true, lastName: true } } },
    });
    return interviewDto(i);
  }

  async removeInterview(ctx: AuthContext, id: string) {
    const cur = await this.prisma.interview.findFirst({ where: { id, application: { organizationId: ctx.orgId } }, select: { id: true } });
    if (!cur) throw notFound('Interview');
    await this.prisma.interview.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ hire
  /**
   * Converts a candidate into an employee atomically. The application row is locked, so two concurrent
   * "hire" clicks serialise and the second one simply returns the employee the first created (`alreadyHired`).
   */
  async hire(ctx: AuthContext, id: string, b: z.infer<typeof hireBody>) {
    if (!can(ctx, 'employee:create')) throw forbidden('MISSING_PERMISSION', 'Missing permission: employee:create');
    if (b.baseSalary !== undefined && !this.hr.canSeeCompensation(ctx)) throw forbidden('COMPENSATION_FORBIDDEN', 'Setting a salary requires the compensation permission');
    const db = this.prisma.tenant(ctx.orgId);
    const cfg = await this.hr.config(ctx.orgId);
    const outcome = await db.$transaction(async (tx) => {
      const rows = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ id: string }[]>`SELECT "id" FROM "JobApplication" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
      if (!rows[0]) throw notFound('Application');
      const a = await tx.jobApplication.findFirstOrThrow({ where: { id }, include: { jobOpening: true } });
      if (a.hiredEmployeeId) return { employeeId: a.hiredEmployeeId, alreadyHired: true };
      if (a.stage === 'REJECTED' || a.stage === 'WITHDRAWN') throw unprocessable('CANDIDATE_NOT_ACTIVE', 'A rejected or withdrawn candidate cannot be hired. Move them back into the pipeline first.');
      await this.checkHireRefs(tx, b);
      const employeeNo = await this.numbering.next(tx as never, ctx.orgId, 'EMPLOYEE');
      const emp = await tx.employee.create({
        data: {
          employeeNo,
          userId: b.userId ?? null,
          firstName: a.firstName,
          lastName: a.lastName,
          email: a.email,
          phone: a.phone,
          departmentId: b.departmentId === undefined ? a.jobOpening.departmentId : b.departmentId,
          managerId: b.managerId === undefined ? a.jobOpening.hiringManagerId : b.managerId,
          jobTitle: b.jobTitle === undefined ? a.jobOpening.title : b.jobTitle,
          employmentType: b.employmentType ?? a.jobOpening.employmentType,
          status: 'ACTIVE',
          hireDate: toDate(b.hireDate),
          baseSalary: b.baseSalary ?? '0',
          currencyCode: cfg.currencyCode,
        } as never,
      });
      await tx.jobApplication.update({ where: { id }, data: { stage: 'HIRED', stageChangedAt: new Date(), hiredEmployeeId: emp.id, rejectionReason: null } });
      return { employeeId: emp.id, alreadyHired: false };
    });
    const e = await db.employee.findFirstOrThrow({ where: { id: outcome.employeeId }, include: { department: { select: { id: true, name: true } }, manager: { select: { id: true, firstName: true, lastName: true } }, user: { select: { id: true, email: true, name: true } } } });
    return { alreadyHired: outcome.alreadyHired, employee: employeeDto(e, this.hr.canSeeCompensation(ctx)), application: await this.application(ctx, id) };
  }

  private async checkHireRefs(tx: TenantTx, b: z.infer<typeof hireBody>) {
    if (b.departmentId && !(await tx.department.findFirst({ where: { id: b.departmentId }, select: { id: true } }))) throw badRequest('INVALID_DEPARTMENT', 'Department not found');
    if (b.managerId && !(await tx.employee.findFirst({ where: { id: b.managerId, deletedAt: null }, select: { id: true } }))) throw badRequest('INVALID_MANAGER', 'Manager not found');
    if (b.userId) {
      if (!(await tx.membership.findFirst({ where: { userId: b.userId, status: 'ACTIVE' }, select: { id: true } }))) throw badRequest('INVALID_USER', 'The user must be an active member of this organization');
      if (await tx.employee.findFirst({ where: { userId: b.userId }, select: { id: true } })) throw conflict('USER_ALREADY_LINKED', 'That user account is already linked to another employee');
    }
  }
}
