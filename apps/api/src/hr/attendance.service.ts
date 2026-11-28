import { Injectable } from '@nestjs/common';
import { Prisma, type Attendance, type AttendanceStatus } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { addDays, assertCan, can, csvRow, eachDate, hhmmToMinutes, isoWeekday, localParts, ymd, ymdReq, zonedToUtc } from './hr-common.js';
import type { AttendanceSettings, attendanceCorrection, attendanceListQuery, attendanceManualCreate } from './hr.schemas.js';

const ACTIVE = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;

export function attendanceDto(a: Attendance & { employee?: { id: string; employeeNo: string; firstName: string; lastName: string } }) {
  return {
    id: a.id,
    employeeId: a.employeeId,
    employee: a.employee ? { id: a.employee.id, employeeNo: a.employee.employeeNo, name: `${a.employee.firstName} ${a.employee.lastName}` } : undefined,
    date: ymdReq(a.date),
    checkInAt: a.checkInAt,
    checkOutAt: a.checkOutAt,
    status: a.status,
    workedMinutes: a.workedMinutes,
    overtimeMinutes: a.overtimeMinutes,
    source: a.source,
    notes: a.notes,
  };
}

const scheduledMinutes = (s: AttendanceSettings) => hhmmToMinutes(s.workEnd) - hhmmToMinutes(s.workStart);

/** Late = clocked in after workStart + grace. */
export function isLate(minutesOfDay: number, s: AttendanceSettings) {
  return minutesOfDay > hhmmToMinutes(s.workStart) + s.graceMinutes;
}
function worked(checkIn: Date, checkOut: Date, s: AttendanceSettings) {
  const w = Math.max(0, Math.floor((checkOut.getTime() - checkIn.getTime()) / 60000));
  return { workedMinutes: w, overtimeMinutes: Math.max(0, w - scheduledMinutes(s)) };
}

export interface DayView {
  date: string;
  weekday: number;
  /** Stored status, or the computed one (ABSENT / HOLIDAY / ON_LEAVE / WEEKEND) when there is no record. */
  status: string;
  computed: boolean;
  attendanceId: string | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  workedMinutes: number;
  overtimeMinutes: number;
  holidayName?: string;
}
export interface MonthTotals {
  present: number;
  late: number;
  halfDay: number;
  remote: number;
  onLeave: number;
  absent: number;
  holidays: number;
  workedMinutes: number;
  overtimeMinutes: number;
  scheduledDays: number;
}

/** Pure month computation: stored rows win; days without a row become ABSENT / HOLIDAY / ON_LEAVE / WEEKEND. */
export function computeMonth(input: {
  from: string;
  to: string;
  today: string;
  hireDate: string;
  terminationDate: string | null;
  rows: Map<string, Attendance>;
  leaveDays: Set<string>;
  holidays: Map<string, string>;
  settings: AttendanceSettings;
}): { days: DayView[]; totals: MonthTotals } {
  const totals: MonthTotals = { present: 0, late: 0, halfDay: 0, remote: 0, onLeave: 0, absent: 0, holidays: 0, workedMinutes: 0, overtimeMinutes: 0, scheduledDays: 0 };
  const days: DayView[] = [];
  for (const date of eachDate(input.from, input.to)) {
    const weekday = isoWeekday(date);
    const row = input.rows.get(date);
    const holidayName = input.holidays.get(date);
    const employed = date >= input.hireDate && (!input.terminationDate || date <= input.terminationDate);
    const scheduled = input.settings.workDays.includes(weekday) && !holidayName && employed;
    if (scheduled) totals.scheduledDays++;
    if (row) {
      days.push({ date, weekday, status: row.status, computed: false, attendanceId: row.id, checkInAt: row.checkInAt, checkOutAt: row.checkOutAt, workedMinutes: row.workedMinutes, overtimeMinutes: row.overtimeMinutes, holidayName });
      totals.workedMinutes += row.workedMinutes;
      totals.overtimeMinutes += row.overtimeMinutes;
      if (row.status === 'PRESENT') totals.present++;
      else if (row.status === 'LATE') (totals.present++, totals.late++);
      else if (row.status === 'HALF_DAY') totals.halfDay++;
      else if (row.status === 'REMOTE') (totals.present++, totals.remote++);
      else if (row.status === 'ON_LEAVE') totals.onLeave++;
      else if (row.status === 'ABSENT') totals.absent++;
      else if (row.status === 'HOLIDAY') totals.holidays++;
      continue;
    }
    let status = 'NONE';
    if (!employed) status = 'NOT_EMPLOYED';
    else if (holidayName) (status = 'HOLIDAY', totals.holidays++);
    else if (!input.settings.workDays.includes(weekday)) status = 'WEEKEND';
    else if (input.leaveDays.has(date)) (status = 'ON_LEAVE', totals.onLeave++);
    else if (date < input.today) (status = 'ABSENT', totals.absent++);
    days.push({ date, weekday, status, computed: true, attendanceId: null, checkInAt: null, checkOutAt: null, workedMinutes: 0, overtimeMinutes: 0, holidayName });
  }
  return { days, totals };
}

@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hr: HrContextService,
  ) {}

  /** Employees without `attendance:manage` only ever see their own rows. */
  private async scopeEmployee(ctx: AuthContext, requested?: string): Promise<string | undefined> {
    if (can(ctx, 'attendance:manage')) return requested;
    const me = await this.hr.requireMe(ctx);
    if (requested && requested !== me.id) throw notFound('Employee');
    return me.id;
  }

  // ------------------------------------------------------------------ clock in / out
  async state(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [me, cfg] = await Promise.all([this.hr.requireMe(ctx, db), this.hr.config(ctx.orgId)]);
    const today = localParts(new Date(), cfg.timezone).date;
    const row = await db.attendance.findFirst({ where: { employeeId: me.id, date: toDate(today) } });
    return { date: today, record: row ? attendanceDto(row) : null, open: !!row && !!row.checkInAt && !row.checkOutAt, schedule: cfg.attendance, timezone: cfg.timezone };
  }

  async clockIn(ctx: AuthContext, notes?: string | null) {
    const db = this.prisma.tenant(ctx.orgId);
    const [me, cfg] = await Promise.all([this.hr.requireMe(ctx, db), this.hr.config(ctx.orgId)]);
    if (!ACTIVE.includes(me.status as (typeof ACTIVE)[number])) throw unprocessable('EMPLOYEE_NOT_ACTIVE', 'Only active employees can clock in');
    const now = new Date();
    const local = localParts(now, cfg.timezone);
    const existing = await db.attendance.findFirst({ where: { employeeId: me.id, date: toDate(local.date) } });
    if (existing) throw conflict(existing.checkOutAt ? 'ALREADY_CLOCKED_OUT' : 'ALREADY_CLOCKED_IN', existing.checkOutAt ? 'Today\'s attendance is already complete' : 'You are already clocked in today');
    try {
      const row = await db.attendance.create({
        data: { employeeId: me.id, date: toDate(local.date), checkInAt: now, status: isLate(local.minutes, cfg.attendance) ? 'LATE' : 'PRESENT', source: 'WEB', notes: notes ?? null } as never,
      });
      return attendanceDto(row);
    } catch (e) {
      // Two simultaneous clock-ins: the unique (employee, date) index lets exactly one win.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('ALREADY_CLOCKED_IN', 'You are already clocked in today');
      throw e;
    }
  }

  async clockOut(ctx: AuthContext, notes?: string | null) {
    const db = this.prisma.tenant(ctx.orgId);
    const [me, cfg] = await Promise.all([this.hr.requireMe(ctx, db), this.hr.config(ctx.orgId)]);
    const now = new Date();
    const row = await db.attendance.findFirst({ where: { employeeId: me.id, date: toDate(localParts(now, cfg.timezone).date) } });
    if (!row || !row.checkInAt) throw conflict('NOT_CLOCKED_IN', 'You have not clocked in today');
    if (row.checkOutAt) throw conflict('ALREADY_CLOCKED_OUT', 'You have already clocked out today');
    const w = worked(row.checkInAt, now, cfg.attendance);
    const status: AttendanceStatus = row.status === 'PRESENT' && w.workedMinutes < scheduledMinutes(cfg.attendance) / 2 ? 'HALF_DAY' : row.status;
    // Conditional update: a double-submit can only close the record once.
    const done = await db.attendance.updateMany({ where: { id: row.id, checkOutAt: null }, data: { checkOutAt: now, status, notes: notes ?? row.notes, ...w } });
    if (done.count !== 1) throw conflict('ALREADY_CLOCKED_OUT', 'You have already clocked out today');
    return attendanceDto(await db.attendance.findFirstOrThrow({ where: { id: row.id } }));
  }

  // ------------------------------------------------------------------ reads
  async list(ctx: AuthContext, q: z.infer<typeof attendanceListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const employeeId = await this.scopeEmployee(ctx, q.employeeId);
    const where: Prisma.AttendanceWhereInput = {
      ...(employeeId ? { employeeId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to ? { date: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { employee: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }, { employeeNo: { contains: q.q, mode: 'insensitive' } }] } } : {}),
    };
    const [rows, total] = await Promise.all([
      db.attendance.findMany({ where, include: { employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true } } }, orderBy: [{ date: 'desc' }, { checkInAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      db.attendance.count({ where }),
    ]);
    return paged(rows.map(attendanceDto), total, q);
  }

  /** Every active employee for one day: the stored record, or the computed state (absent / holiday / on leave). */
  async daily(ctx: AuthContext, date?: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cfg = await this.hr.config(ctx.orgId);
    const day = date ?? localParts(new Date(), cfg.timezone).date;
    const scope = await this.scopeEmployee(ctx);
    const emps = await db.employee.findMany({ where: { deletedAt: null, status: { in: [...ACTIVE] }, hireDate: { lte: toDate(day) }, ...(scope ? { id: scope } : {}) }, select: { id: true, employeeNo: true, firstName: true, lastName: true, hireDate: true, terminationDate: true }, orderBy: [{ firstName: 'asc' }], take: 1000 });
    const [rows, leave, holidays] = await Promise.all([
      db.attendance.findMany({ where: { date: toDate(day), employeeId: { in: emps.map((e) => e.id) } } }),
      db.leaveRequest.findMany({ where: { status: 'APPROVED', startDate: { lte: toDate(day) }, endDate: { gte: toDate(day) }, employeeId: { in: emps.map((e) => e.id) } }, select: { employeeId: true } }),
      this.hr.holidays(ctx.orgId, day, day),
    ]);
    const byEmp = new Map(rows.map((r) => [r.employeeId, r]));
    const onLeave = new Set(leave.map((l) => l.employeeId));
    const today = localParts(new Date(), cfg.timezone).date;
    const nonWorking = !cfg.attendance.workDays.includes(isoWeekday(day)) || holidays.has(day);
    const items = emps.map((e) => {
      const r = byEmp.get(e.id);
      let status: string = r?.status ?? 'NONE';
      let computed = false;
      if (!r) {
        computed = true;
        if (holidays.has(day)) status = 'HOLIDAY';
        else if (!cfg.attendance.workDays.includes(isoWeekday(day))) status = 'WEEKEND';
        else if (onLeave.has(e.id)) status = 'ON_LEAVE';
        else if (day < today || (day === today && localParts(new Date(), cfg.timezone).minutes > hhmmToMinutes(cfg.attendance.workStart) + cfg.attendance.graceMinutes)) status = 'ABSENT';
        else status = 'NOT_YET';
      }
      return { employeeId: e.id, employeeNo: e.employeeNo, name: `${e.firstName} ${e.lastName}`, status, computed, attendanceId: r?.id ?? null, checkInAt: r?.checkInAt ?? null, checkOutAt: r?.checkOutAt ?? null, workedMinutes: r?.workedMinutes ?? 0, overtimeMinutes: r?.overtimeMinutes ?? 0 };
    });
    return { date: day, nonWorkingDay: nonWorking, holidayName: holidays.get(day) ?? null, items };
  }

  /** Month view. With `employeeId` (or for a self-service user): the per-day calendar plus totals; otherwise per-employee totals. */
  async monthly(ctx: AuthContext, month: string, employeeId?: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cfg = await this.hr.config(ctx.orgId);
    const scope = await this.scopeEmployee(ctx, employeeId);
    const from = `${month}-01`;
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1));
    const to = addDays(next.toISOString().slice(0, 10), -1);
    const today = localParts(new Date(), cfg.timezone).date;
    const emps = await db.employee.findMany({
      where: { deletedAt: null, hireDate: { lte: toDate(to) }, OR: [{ terminationDate: null }, { terminationDate: { gte: toDate(from) } }], ...(scope ? { id: scope } : {}) },
      select: { id: true, employeeNo: true, firstName: true, lastName: true, hireDate: true, terminationDate: true },
      orderBy: { firstName: 'asc' },
      take: 1000,
    });
    const ids = emps.map((e) => e.id);
    const [rows, leaves, holidays] = await Promise.all([
      db.attendance.findMany({ where: { employeeId: { in: ids }, date: { gte: toDate(from), lte: toDate(to) } } }),
      db.leaveRequest.findMany({ where: { employeeId: { in: ids }, status: 'APPROVED', startDate: { lte: toDate(to) }, endDate: { gte: toDate(from) } }, select: { employeeId: true, startDate: true, endDate: true } }),
      this.hr.holidays(ctx.orgId, from, to),
    ]);
    const perEmp = emps.map((e) => {
      const myRows = new Map(rows.filter((r) => r.employeeId === e.id).map((r) => [ymdReq(r.date), r]));
      const leaveDays = new Set<string>();
      for (const l of leaves.filter((x) => x.employeeId === e.id)) for (const d of eachDate(ymdReq(l.startDate) < from ? from : ymdReq(l.startDate), ymdReq(l.endDate) > to ? to : ymdReq(l.endDate))) leaveDays.add(d);
      const res = computeMonth({ from, to, today, hireDate: ymdReq(e.hireDate), terminationDate: ymd(e.terminationDate), rows: myRows, leaveDays, holidays, settings: cfg.attendance });
      return { employee: { id: e.id, employeeNo: e.employeeNo, name: `${e.firstName} ${e.lastName}` }, ...res };
    });
    if (scope) {
      const one = perEmp[0];
      return { month, from, to, employee: one?.employee ?? null, days: one?.days ?? [], totals: one?.totals ?? null, schedule: cfg.attendance };
    }
    return { month, from, to, schedule: cfg.attendance, employees: perEmp.map((p) => ({ ...p.employee, ...p.totals })) };
  }

  async exportCsv(ctx: AuthContext, q: { from: string; to: string; employeeId?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    if (q.from > q.to) throw badRequest('INVALID_RANGE', 'The start date must not be after the end date');
    if (eachDate(q.from, q.to).length > 400) throw badRequest('RANGE_TOO_LARGE', 'Export at most 400 days at a time');
    const rows = await db.attendance.findMany({
      where: { date: { gte: toDate(q.from), lte: toDate(q.to) }, ...(q.employeeId ? { employeeId: q.employeeId } : {}) },
      include: { employee: { select: { employeeNo: true, firstName: true, lastName: true } } },
      orderBy: [{ date: 'asc' }, { employeeId: 'asc' }],
      take: 50_000,
    });
    const cfg = await this.hr.config(ctx.orgId);
    const hm = (d: Date | null) => (d ? `${String(Math.floor(localParts(d, cfg.timezone).minutes / 60)).padStart(2, '0')}:${String(localParts(d, cfg.timezone).minutes % 60).padStart(2, '0')}` : '');
    const lines = [csvRow(['employee_no', 'employee', 'date', 'status', 'check_in', 'check_out', 'worked_minutes', 'overtime_minutes', 'source', 'notes'])];
    for (const r of rows) lines.push(csvRow([r.employee.employeeNo, `${r.employee.firstName} ${r.employee.lastName}`, ymdReq(r.date), r.status, hm(r.checkInAt), hm(r.checkOutAt), r.workedMinutes, r.overtimeMinutes, r.source, r.notes]));
    return { csv: `${lines.join('\r\n')}\r\n`, filename: `attendance_${q.from}_${q.to}.csv` };
  }

  // ------------------------------------------------------------------ HR corrections (audited)
  private async auditCorrection(ctx: AuthContext, action: string, entityId: string, changes: unknown) {
    await this.prisma.activityLog.create({ data: { organizationId: ctx.orgId, userId: ctx.userId, apiKeyId: ctx.apiKeyId, action, entityType: 'Attendance', entityId, changes: changes as Prisma.InputJsonValue, ipAddress: ctx.ip, userAgent: ctx.userAgent } });
  }

  async createManual(ctx: AuthContext, b: z.infer<typeof attendanceManualCreate>) {
    assertCan(ctx, 'attendance:manage');
    const db = this.prisma.tenant(ctx.orgId);
    const cfg = await this.hr.config(ctx.orgId);
    const emp = await db.employee.findFirst({ where: { id: b.employeeId, deletedAt: null }, select: { id: true } });
    if (!emp) throw notFound('Employee');
    const times = this.resolveTimes(b.date, b.checkInTime, b.checkOutTime, cfg.timezone);
    const status = b.status ?? this.deriveStatus(times.checkInAt, cfg.attendance, cfg.timezone, !!times.checkInAt);
    const w = times.checkInAt && times.checkOutAt ? worked(times.checkInAt, times.checkOutAt, cfg.attendance) : { workedMinutes: 0, overtimeMinutes: 0 };
    try {
      const row = await db.attendance.create({ data: { employeeId: emp.id, date: toDate(b.date), checkInAt: times.checkInAt, checkOutAt: times.checkOutAt, status, source: 'MANUAL', notes: b.notes ?? null, ...w } as never });
      await this.auditCorrection(ctx, 'attendance.manual_create', row.id, { after: attendanceDto(row), reason: b.reason });
      return attendanceDto(row);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('ATTENDANCE_EXISTS', 'There is already a record for this employee and day. Correct it instead.');
      throw e;
    }
  }

  async correct(ctx: AuthContext, id: string, b: z.infer<typeof attendanceCorrection>) {
    assertCan(ctx, 'attendance:manage');
    const db = this.prisma.tenant(ctx.orgId);
    const cfg = await this.hr.config(ctx.orgId);
    const cur = await db.attendance.findFirst({ where: { id } });
    if (!cur) throw notFound('Attendance record');
    const date = ymdReq(cur.date);
    const toUtc = (t: string | null) => (t ? zonedToUtc(date, t, cfg.timezone) : null);
    const inTime = b.checkInTime === undefined ? cur.checkInAt : toUtc(b.checkInTime);
    const outTime = b.checkOutTime === undefined ? cur.checkOutAt : toUtc(b.checkOutTime);
    if (inTime && outTime && outTime <= inTime) throw badRequest('INVALID_TIMES', 'Check-out must be after check-in');
    if (outTime && !inTime) throw badRequest('INVALID_TIMES', 'A check-out needs a check-in');
    const status = b.status ?? (b.checkInTime !== undefined || b.checkOutTime !== undefined ? this.deriveStatus(inTime, cfg.attendance, cfg.timezone, !!inTime, cur.status) : cur.status);
    const w = inTime && outTime ? worked(inTime, outTime, cfg.attendance) : { workedMinutes: 0, overtimeMinutes: 0 };
    const row = await db.attendance.update({ where: { id }, data: { checkInAt: inTime, checkOutAt: outTime, status, notes: b.notes === undefined ? cur.notes : b.notes, source: 'MANUAL', ...w } });
    await this.auditCorrection(ctx, 'attendance.correction', id, { before: attendanceDto(cur), after: attendanceDto(row), reason: b.reason });
    return attendanceDto(row);
  }

  private resolveTimes(date: string, inT: string | null | undefined, outT: string | null | undefined, tz: string) {
    const checkInAt = inT ? zonedToUtc(date, inT, tz) : null;
    const checkOutAt = outT ? zonedToUtc(date, outT, tz) : null;
    if (checkInAt && checkOutAt && checkOutAt <= checkInAt) throw badRequest('INVALID_TIMES', 'Check-out must be after check-in');
    if (checkOutAt && !checkInAt) throw badRequest('INVALID_TIMES', 'A check-out needs a check-in');
    return { checkInAt, checkOutAt };
  }

  private deriveStatus(checkIn: Date | null, s: AttendanceSettings, tz: string, hasIn: boolean, fallback: AttendanceStatus = 'PRESENT'): AttendanceStatus {
    if (!hasIn || !checkIn) return fallback;
    return isLate(localParts(checkIn, tz).minutes, s) ? 'LATE' : 'PRESENT';
  }
}
