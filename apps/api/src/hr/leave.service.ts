import { Injectable } from '@nestjs/common';
import { Prisma, type LeaveRequest, type LeaveType } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { D, ZERO } from '../common/money.js';
import { paged, skipTake, todayStr, toDate } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { assertCan, can, countWorkingDays, eachDate, isoWeekday, ymdReq } from './hr-common.js';
import type { holidayCreate, leaveAllocate, leaveBalancePatch, leaveRequestCreate, leaveRequestQuery, leaveTypeCreate, leaveTypePatch } from './hr.schemas.js';

const d2 = (v: Prisma.Decimal.Value) => D(v).toFixed(2);
const LIVE = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;

type RequestRow = LeaveRequest & { employee?: { id: string; employeeNo: string; firstName: string; lastName: string; managerId: string | null; userId: string | null }; leaveType?: Pick<LeaveType, 'id' | 'name' | 'code' | 'isPaid' | 'color'> };

export function leaveRequestDto(r: RequestRow) {
  return {
    id: r.id,
    employeeId: r.employeeId,
    employee: r.employee ? { id: r.employee.id, employeeNo: r.employee.employeeNo, name: `${r.employee.firstName} ${r.employee.lastName}` } : undefined,
    leaveTypeId: r.leaveTypeId,
    leaveType: r.leaveType,
    startDate: ymdReq(r.startDate),
    endDate: ymdReq(r.endDate),
    days: d2(r.days),
    isHalfDay: r.isHalfDay,
    reason: r.reason,
    status: r.status,
    decidedById: r.decidedById,
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt,
  };
}

export function leaveTypeDto(t: LeaveType) {
  return { id: t.id, name: t.name, code: t.code, defaultDaysPerYear: d2(t.defaultDaysPerYear), isPaid: t.isPaid, requiresApproval: t.requiresApproval, carryOverMaxDays: d2(t.carryOverMaxDays), color: t.color, isActive: t.isActive };
}

@Injectable()
export class LeaveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hr: HrContextService,
  ) {}

  // ------------------------------------------------------------------ leave types
  async types(ctx: AuthContext, includeInactive = false) {
    const rows = await this.prisma.tenant(ctx.orgId).leaveType.findMany({ where: includeInactive || can(ctx, 'leave:manage_types') ? {} : { isActive: true }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
    return rows.map(leaveTypeDto);
  }

  async createType(ctx: AuthContext, b: z.infer<typeof leaveTypeCreate>) {
    const row = await this.prisma.tenant(ctx.orgId).leaveType.create({ data: { name: b.name, code: b.code, defaultDaysPerYear: b.defaultDaysPerYear, isPaid: b.isPaid, requiresApproval: b.requiresApproval, carryOverMaxDays: b.carryOverMaxDays, color: b.color ?? null, isActive: b.isActive } as never });
    return leaveTypeDto(row);
  }

  async updateType(ctx: AuthContext, id: string, b: z.infer<typeof leaveTypePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.leaveType.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Leave type');
    return leaveTypeDto(await db.leaveType.update({ where: { id }, data: b }));
  }

  async removeType(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.leaveType.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Leave type');
    const used = await db.leaveRequest.count({ where: { leaveTypeId: id } });
    if (used) throw conflict('LEAVE_TYPE_IN_USE', 'This leave type has requests. Deactivate it instead of deleting it.', { requests: used });
    await this.prisma.leaveBalance.deleteMany({ where: { leaveTypeId: id, employee: { organizationId: ctx.orgId } } });
    await db.leaveType.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ holidays
  async holidays(ctx: AuthContext, year?: number) {
    const y = year ?? new Date().getUTCFullYear();
    const rows = await this.prisma.tenant(ctx.orgId).holiday.findMany({ where: { date: { gte: toDate(`${y}-01-01`), lte: toDate(`${y}-12-31`) } }, orderBy: { date: 'asc' } });
    return rows.map((h) => ({ id: h.id, date: ymdReq(h.date), name: h.name }));
  }
  async createHoliday(ctx: AuthContext, b: z.infer<typeof holidayCreate>) {
    const h = await this.prisma.tenant(ctx.orgId).holiday.create({ data: { date: toDate(b.date), name: b.name } as never });
    return { id: h.id, date: ymdReq(h.date), name: h.name };
  }
  async removeHoliday(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.holiday.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Holiday');
    await db.holiday.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ working-day calculation
  /** Working days between two dates: skips non-working weekdays (organization schedule) and public holidays. */
  async workingDays(orgId: string, start: string, end: string, halfDay: boolean): Promise<{ days: Prisma.Decimal; holidays: string[] }> {
    if (start > end) throw badRequest('INVALID_RANGE', 'The start date must not be after the end date');
    if (halfDay && start !== end) throw badRequest('INVALID_RANGE', 'A half day must be a single day');
    if (eachDate(start, end).length > 366) throw badRequest('RANGE_TOO_LARGE', 'A leave request cannot span more than a year');
    const [cfg, hol] = await Promise.all([this.hr.config(orgId), this.hr.holidays(orgId, start, end)]);
    const n = countWorkingDays(start, end, cfg.attendance.workDays, new Set(hol.keys()));
    return { days: halfDay ? D(n > 0 ? '0.5' : '0') : D(n), holidays: [...hol.keys()] };
  }

  // ------------------------------------------------------------------ balances
  /** Creates the missing balance row for (employee, type, year) from the type default; concurrency-safe. */
  private async ensureBalance(tx: TenantTx | Prisma.TransactionClient, employeeId: string, type: LeaveType, year: number) {
    await (tx as Prisma.TransactionClient).leaveBalance.createMany({ data: [{ employeeId, leaveTypeId: type.id, year, entitled: type.defaultDaysPerYear }], skipDuplicates: true });
  }

  async balances(ctx: AuthContext, q: { year?: number; employeeId?: string }) {
    const year = q.year ?? new Date().getUTCFullYear();
    const db = this.prisma.tenant(ctx.orgId);
    let employeeId = q.employeeId;
    if (!can(ctx, 'leave:approve')) {
      const me = await this.hr.requireMe(ctx, db);
      if (employeeId && employeeId !== me.id) throw notFound('Employee');
      employeeId = me.id;
    }
    if (employeeId) {
      const emp = await db.employee.findFirst({ where: { id: employeeId, deletedAt: null }, select: { id: true } });
      if (!emp) throw notFound('Employee');
      // Lazily grant this year's default entitlement so a new joiner sees their balances straight away.
      const types = await db.leaveType.findMany({ where: { isActive: true, isPaid: true, defaultDaysPerYear: { gt: 0 } } });
      await Promise.all(types.map((t) => this.ensureBalance(this.prisma, emp.id, t, year)));
    }
    const rows = await this.prisma.leaveBalance.findMany({
      where: { year, ...(employeeId ? { employeeId } : {}), employee: { organizationId: ctx.orgId, deletedAt: null }, leaveType: { organizationId: ctx.orgId } },
      include: { leaveType: { select: { id: true, name: true, code: true, isPaid: true, color: true } }, employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true } } },
      orderBy: [{ employee: { firstName: 'asc' } }, { leaveType: { name: 'asc' } }],
      take: 2000,
    });
    return rows.map((b) => ({
      id: b.id,
      employeeId: b.employeeId,
      employee: { id: b.employee.id, employeeNo: b.employee.employeeNo, name: `${b.employee.firstName} ${b.employee.lastName}` },
      leaveTypeId: b.leaveTypeId,
      leaveType: b.leaveType,
      year: b.year,
      entitled: d2(b.entitled),
      carriedOver: d2(b.carriedOver),
      used: d2(b.used),
      remaining: d2(D(b.entitled).plus(b.carriedOver).minus(b.used)),
    }));
  }

  async allocate(ctx: AuthContext, b: z.infer<typeof leaveAllocate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const [emps, types] = await Promise.all([db.employee.findMany({ where: { deletedAt: null, status: { in: [...LIVE] } }, select: { id: true } }), db.leaveType.findMany({ where: { isActive: true, isPaid: true, defaultDaysPerYear: { gt: 0 } } })]);
    const prev = b.carryOver ? await this.prisma.leaveBalance.findMany({ where: { year: b.year - 1, employee: { organizationId: ctx.orgId } } }) : [];
    const rows: Prisma.LeaveBalanceCreateManyInput[] = [];
    for (const e of emps)
      for (const t of types) {
        let carried = ZERO;
        const p = prev.find((x) => x.employeeId === e.id && x.leaveTypeId === t.id);
        if (p) {
          const left = D(p.entitled).plus(p.carriedOver).minus(p.used);
          carried = left.greaterThan(0) ? (left.lessThan(t.carryOverMaxDays) ? left : D(t.carryOverMaxDays)) : ZERO;
        }
        rows.push({ employeeId: e.id, leaveTypeId: t.id, year: b.year, entitled: t.defaultDaysPerYear, carriedOver: carried });
      }
    const res = await this.prisma.leaveBalance.createMany({ data: rows, skipDuplicates: true });
    return { year: b.year, created: res.count, employees: emps.length, types: types.length };
  }

  async adjustBalance(ctx: AuthContext, id: string, b: z.infer<typeof leaveBalancePatch>) {
    const cur = await this.prisma.leaveBalance.findFirst({ where: { id, employee: { organizationId: ctx.orgId }, leaveType: { organizationId: ctx.orgId } } });
    if (!cur) throw notFound('Leave balance');
    const entitled = b.entitled !== undefined ? D(b.entitled) : D(cur.entitled);
    const carried = b.carriedOver !== undefined ? D(b.carriedOver) : D(cur.carriedOver);
    if (entitled.plus(carried).lessThan(cur.used)) throw unprocessable('BALANCE_BELOW_USED', 'Entitlement cannot be lower than the days already used', { used: d2(cur.used) });
    const upd = await this.prisma.leaveBalance.update({ where: { id }, data: { entitled, carriedOver: carried } });
    return { id: upd.id, entitled: d2(upd.entitled), carriedOver: d2(upd.carriedOver), used: d2(upd.used) };
  }

  // ------------------------------------------------------------------ requests: read
  private async visibleEmployeeIds(ctx: AuthContext): Promise<{ all: true } | { ids: string[]; meId: string }> {
    if (can(ctx, 'leave:approve')) return { all: true };
    const db = this.prisma.tenant(ctx.orgId);
    const me = await this.hr.requireMe(ctx, db);
    const team = await db.employee.findMany({ where: { managerId: me.id, deletedAt: null }, select: { id: true } });
    return { ids: [me.id, ...team.map((t) => t.id)], meId: me.id };
  }

  async list(ctx: AuthContext, q: z.infer<typeof leaveRequestQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const vis = await this.visibleEmployeeIds(ctx);
    const where: Prisma.LeaveRequestWhereInput = {
      ...('all' in vis ? {} : { employeeId: { in: vis.ids } }),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.from ? { endDate: { gte: toDate(q.from) } } : {}),
      ...(q.to ? { startDate: { lte: toDate(q.to) } } : {}),
    };
    if (!('all' in vis) && q.employeeId && !vis.ids.includes(q.employeeId)) throw notFound('Employee');
    const [rows, total] = await Promise.all([
      db.leaveRequest.findMany({
        where,
        include: { employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, managerId: true, userId: true } }, leaveType: { select: { id: true, name: true, code: true, isPaid: true, color: true } } },
        orderBy: [{ status: 'asc' }, { startDate: 'desc' }, { id: 'asc' }],
        ...skipTake(q),
      }),
      db.leaveRequest.count({ where }),
    ]);
    const meId = 'meId' in vis ? vis.meId : null;
    return paged(
      rows.map((r) => ({ ...leaveRequestDto(r), canDecide: this.mayDecide(ctx, r.employee!, meId), isOwn: r.employeeId === meId })),
      total,
      q,
    );
  }

  private mayDecide(ctx: AuthContext, emp: { id: string; managerId: string | null; userId: string | null }, meId: string | null) {
    if (emp.userId && emp.userId === ctx.userId) return false; // never your own request
    return can(ctx, 'leave:approve') || (!!meId && emp.managerId === meId);
  }

  /** Team calendar: pending + approved leave overlapping the window, plus public holidays. No reasons are exposed. */
  async calendar(ctx: AuthContext, from: string, to: string) {
    if (from > to) throw badRequest('INVALID_RANGE', 'The start date must not be after the end date');
    if (eachDate(from, to).length > 100) throw badRequest('RANGE_TOO_LARGE', 'Choose at most 100 days');
    const [rows, hol, cfg] = await Promise.all([
      this.prisma.tenant(ctx.orgId).leaveRequest.findMany({
        where: { status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: toDate(to) }, endDate: { gte: toDate(from) }, employee: { deletedAt: null } },
        include: { employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, managerId: true, userId: true } }, leaveType: { select: { id: true, name: true, code: true, isPaid: true, color: true } } },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        take: 1000,
      }),
      this.hr.holidays(ctx.orgId, from, to),
      this.hr.config(ctx.orgId),
    ]);
    return {
      from,
      to,
      workDays: cfg.attendance.workDays,
      holidays: [...hol].map(([date, name]) => ({ date, name })),
      requests: rows.map((r) => ({ id: r.id, employeeId: r.employeeId, employeeName: `${r.employee.firstName} ${r.employee.lastName}`, leaveType: r.leaveType, startDate: ymdReq(r.startDate), endDate: ymdReq(r.endDate), days: d2(r.days), isHalfDay: r.isHalfDay, status: r.status })),
    };
  }

  // ------------------------------------------------------------------ requests: create
  async create(ctx: AuthContext, b: z.infer<typeof leaveRequestCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    let employeeId: string;
    if (b.employeeId) {
      const me = await this.hr.me(ctx, db);
      if (me?.id !== b.employeeId) assertCan(ctx, 'leave:approve'); // HR may file on someone's behalf
      employeeId = b.employeeId;
    } else employeeId = (await this.hr.requireMe(ctx, db)).id;

    const emp = await db.employee.findFirst({ where: { id: employeeId, deletedAt: null }, select: { id: true, status: true } });
    if (!emp) throw notFound('Employee');
    if (!LIVE.includes(emp.status as (typeof LIVE)[number])) throw unprocessable('EMPLOYEE_NOT_ACTIVE', 'Leave can only be requested for active employees');
    const type = await db.leaveType.findFirst({ where: { id: b.leaveTypeId } });
    if (!type) throw badRequest('INVALID_LEAVE_TYPE', 'Leave type not found');
    if (!type.isActive) throw badRequest('INVALID_LEAVE_TYPE', 'This leave type is no longer available');
    if (b.startDate.slice(0, 4) !== b.endDate.slice(0, 4)) throw badRequest('LEAVE_CROSS_YEAR', 'Split requests that span two calendar years into one request per year');
    const { days } = await this.workingDays(ctx.orgId, b.startDate, b.endDate, b.isHalfDay);
    if (days.isZero()) throw unprocessable('NO_WORKING_DAYS', 'The selected dates contain no working days');
    const year = Number(b.startDate.slice(0, 4));

    const created = await db.$transaction(async (tx) => {
      // Serialise this employee's requests so two simultaneous submissions cannot both pass the overlap check.
      await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`leave:${employeeId}`}))`;
      const overlap = await tx.leaveRequest.findFirst({ where: { employeeId, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: toDate(b.endDate) }, endDate: { gte: toDate(b.startDate) } }, select: { id: true, startDate: true, endDate: true } });
      if (overlap) throw conflict('LEAVE_OVERLAP', `Overlaps an existing request (${ymdReq(overlap.startDate)} to ${ymdReq(overlap.endDate)})`, { requestId: overlap.id });
      if (type.isPaid) {
        await this.ensureBalance(tx, employeeId, type, year);
        const bal = await tx.leaveBalance.findFirstOrThrow({ where: { employeeId, leaveTypeId: type.id, year } });
        const remaining = D(bal.entitled).plus(bal.carriedOver).minus(bal.used);
        if (remaining.lessThan(days)) throw unprocessable('INSUFFICIENT_BALANCE', `Only ${d2(remaining)} day(s) of ${type.name} remain`, { remaining: d2(remaining), requested: d2(days) });
      }
      const row = await tx.leaveRequest.create({ data: { employeeId, leaveTypeId: type.id, startDate: toDate(b.startDate), endDate: toDate(b.endDate), days, isHalfDay: b.isHalfDay, reason: b.reason ?? null } as never });
      if (!type.requiresApproval) await this.applyApproval(tx, ctx, row.id, null, 'Auto-approved: this leave type needs no approval');
      return row.id;
    });
    return this.getOne(ctx, created);
  }

  async getOne(ctx: AuthContext, id: string) {
    const r = await this.prisma.tenant(ctx.orgId).leaveRequest.findFirst({
      where: { id },
      include: { employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, managerId: true, userId: true } }, leaveType: { select: { id: true, name: true, code: true, isPaid: true, color: true } } },
    });
    if (!r) throw notFound('Leave request');
    return leaveRequestDto(r);
  }

  // ------------------------------------------------------------------ requests: decide
  /** The caller may decide when they hold leave:approve or manage the requester; never their own request. */
  private async authoriseDecision(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.leaveRequest.findFirst({ where: { id }, include: { employee: { select: { id: true, managerId: true, userId: true } } } });
    if (!r) throw notFound('Leave request');
    const me = await this.hr.me(ctx, db);
    if (r.employee.userId && r.employee.userId === ctx.userId) throw forbidden('SELF_APPROVAL', 'You cannot decide your own leave request');
    if (!can(ctx, 'leave:approve') && !(me && r.employee.managerId === me.id)) throw forbidden('NOT_APPROVER', 'Only HR or the employee\'s manager can decide this request');
    return r;
  }

  /** Moves PENDING -> APPROVED and deducts the balance atomically (inside the caller's transaction). */
  private async applyApproval(tx: TenantTx, ctx: AuthContext, id: string, decidedById: string | null, note: string | null) {
    const flipped = await tx.leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'APPROVED', decidedById, decidedAt: new Date(), decisionNote: note } });
    if (flipped.count !== 1) throw conflict('LEAVE_NOT_PENDING', 'This request has already been decided');
    const r = await tx.leaveRequest.findFirstOrThrow({ where: { id }, include: { leaveType: true } });
    if (r.leaveType.isPaid) {
      const year = r.startDate.getUTCFullYear();
      await this.ensureBalance(tx, r.employeeId, r.leaveType, year);
      // Single conditional UPDATE: two concurrent approvals cannot both pass the remaining-days check.
      const updated = await (tx as unknown as Prisma.TransactionClient).$executeRaw`
        UPDATE "LeaveBalance" SET "used" = "used" + ${r.days}
        WHERE "employeeId" = ${r.employeeId} AND "leaveTypeId" = ${r.leaveTypeId} AND "year" = ${year}
          AND ("entitled" + "carriedOver" - "used") >= ${r.days}`;
      if (updated !== 1) throw unprocessable('INSUFFICIENT_BALANCE', `Not enough ${r.leaveType.name} balance to approve ${d2(r.days)} day(s)`, { requested: d2(r.days) });
    }
  }

  async approve(ctx: AuthContext, id: string, note?: string | null) {
    await this.authoriseDecision(ctx, id);
    await this.prisma.tenant(ctx.orgId).$transaction((tx) => this.applyApproval(tx, ctx, id, ctx.userId ?? null, note ?? null));
    return this.getOne(ctx, id);
  }

  async reject(ctx: AuthContext, id: string, note: string) {
    await this.authoriseDecision(ctx, id);
    const done = await this.prisma.tenant(ctx.orgId).leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REJECTED', decidedById: ctx.userId ?? null, decidedAt: new Date(), decisionNote: note } });
    if (done.count !== 1) throw conflict('LEAVE_NOT_PENDING', 'This request has already been decided');
    return this.getOne(ctx, id);
  }

  /** Owner (while not yet started) or HR/manager (any time). Approved leave gives the days back. */
  async cancel(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.leaveRequest.findFirst({ where: { id }, include: { employee: { select: { id: true, managerId: true, userId: true } }, leaveType: true } });
    if (!r) throw notFound('Leave request');
    const mine = !!r.employee.userId && r.employee.userId === ctx.userId;
    const me = await this.hr.me(ctx, db);
    const privileged = can(ctx, 'leave:approve') || (!!me && r.employee.managerId === me.id);
    if (!mine && !privileged) throw forbidden('NOT_ALLOWED', 'You cannot cancel this request');
    if (mine && !privileged && r.status === 'APPROVED' && ymdReq(r.startDate) <= todayStr()) throw conflict('LEAVE_STARTED', 'Leave that has already started can only be cancelled by HR or your manager');
    await db.$transaction(async (tx) => {
      // The refund must follow the status the UPDATE actually flipped, not the one read above: an approval that commits
      // between our read and this write would otherwise be cancelled while its days stay deducted.
      const patch = { status: 'CANCELLED' as const, decidedAt: new Date(), decidedById: ctx.userId ?? null };
      const wasApproved = await tx.leaveRequest.updateMany({ where: { id, status: 'APPROVED' }, data: patch });
      if (wasApproved.count === 1) {
        // Only one caller can flip APPROVED -> CANCELLED, so the refund cannot run twice.
        if (r.leaveType.isPaid) {
          await (tx as unknown as Prisma.TransactionClient).$executeRaw`
            UPDATE "LeaveBalance" SET "used" = GREATEST("used" - ${r.days}, 0)
            WHERE "employeeId" = ${r.employeeId} AND "leaveTypeId" = ${r.leaveTypeId} AND "year" = ${r.startDate.getUTCFullYear()}`;
        }
        return;
      }
      const wasPending = await tx.leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: patch });
      if (wasPending.count !== 1) throw conflict('LEAVE_NOT_CANCELLABLE', 'Only pending or approved requests can be cancelled');
    });
    return this.getOne(ctx, id);
  }

  /** Approved unpaid-leave working days of one employee inside a window (used by payroll proration). */
  async unpaidDays(orgId: string, employeeIds: string[], from: string, to: string, workDays: readonly number[], holidays: ReadonlySet<string>): Promise<Map<string, Prisma.Decimal>> {
    const rows = await this.prisma.tenant(orgId).leaveRequest.findMany({
      where: { employeeId: { in: employeeIds }, status: 'APPROVED', leaveType: { isPaid: false }, startDate: { lte: toDate(to) }, endDate: { gte: toDate(from) } },
      select: { employeeId: true, startDate: true, endDate: true, isHalfDay: true },
    });
    const out = new Map<string, Prisma.Decimal>();
    for (const r of rows) {
      const s = ymdReq(r.startDate) < from ? from : ymdReq(r.startDate);
      const e = ymdReq(r.endDate) > to ? to : ymdReq(r.endDate);
      let n = D(0);
      for (const day of eachDate(s, e)) if (workDays.includes(isoWeekday(day)) && !holidays.has(day)) n = n.plus(r.isHalfDay ? '0.5' : 1);
      out.set(r.employeeId, (out.get(r.employeeId) ?? D(0)).plus(n));
    }
    return out;
  }
}
