import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { D } from '../common/money.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDaysStr, instantToLocal, todayIn, weekStartOf } from './tz.js';
import { advisoryLock, assertProject, can, dateOnly, fmt, orgTimeZone, USER_BRIEF, type Db } from './work-common.js';
import type { periodBody, timeEntryCreate, timeEntryPatch, timeListQuery, timerStartBody, weekQuery } from './work.schemas.js';

const INCLUDE = {
  project: { select: { id: true, code: true, name: true, color: true, billingType: true } },
  task: { select: { id: true, title: true } },
  user: { select: USER_BRIEF },
} satisfies Prisma.TimeEntryInclude;
type EntryRow = Prisma.TimeEntryGetPayload<{ include: typeof INCLUDE }>;

const EDITABLE = ['DRAFT', 'REJECTED'] as const;
/** Transactions that queue on an advisory lock may wait for a pooled connection / the lock for a while under a burst. */
export const LOCKED_TX = { maxWait: 15_000, timeout: 20_000 } as const;
const isRunning =(e: { startedAt: Date | null; endedAt: Date | null }) => !!e.startedAt && !e.endedAt;

export const entryView = (e: EntryRow) => ({ ...e, workDate: dateOnly(e.workDate), hourlyRate: fmt(e.hourlyRate), running: isRunning(e) });

@Injectable()
export class TimeService {
  constructor(private readonly prisma: PrismaService) {}

  private db(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId);
  }

  private requireUser(ctx: AuthContext): string {
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'Time tracking needs a signed-in user (API keys cannot log time)');
    return ctx.userId;
  }

  /** Task wins over project: a task's project is authoritative. Returns the project/task to store plus the billable default. */
  private async resolveRefs(db: Db, b: { projectId?: string | null; taskId?: string | null }) {
    let projectId = b.projectId ?? null;
    let taskId = b.taskId ?? null;
    if (taskId) {
      const t = await db.task.findFirst({ where: { id: taskId }, select: { id: true, projectId: true } });
      if (!t) throw badRequest('TASK_NOT_FOUND', 'Task not found');
      if (projectId && t.projectId !== projectId) throw badRequest('PROJECT_TASK_MISMATCH', 'The task does not belong to that project');
      projectId = t.projectId;
      taskId = t.id;
    }
    let billable = false;
    if (projectId) {
      const p = await assertProject(db, projectId);
      if (p.isArchived) throw conflict('PROJECT_ARCHIVED', 'Time cannot be logged on an archived project');
      billable = p.billingType !== 'NON_BILLABLE';
    }
    return { projectId, taskId, billable };
  }

  /** A person cannot log more than 24 hours on one day. */
  private async assertDayCapacity(db: Db, userId: string, workDate: string, adding: number, excludeId?: string) {
    const sum = await db.timeEntry.aggregate({ where: { userId, workDate: toDate(workDate), ...(excludeId ? { id: { not: excludeId } } : {}) }, _sum: { durationMinutes: true } });
    if ((sum._sum.durationMinutes ?? 0) + adding > 24 * 60) throw unprocessable('DAY_OVER_24H', 'More than 24 hours cannot be logged on a single day');
  }

  // ------------------------------------------------------------------ list / week
  async list(ctx: AuthContext, q: z.infer<typeof timeListQuery>) {
    const db = this.db(ctx);
    const seeAll = can(ctx, 'timesheet:approve');
    const asked = q.userId === 'me' ? (ctx.userId ?? '__none__') : q.userId;
    const userId = seeAll ? asked : (ctx.userId ?? '__none__');
    if (!seeAll && asked && asked !== userId) throw forbidden('OTHER_USERS_TIME', 'You can only see your own time entries');
    const where: Prisma.TimeEntryWhereInput = {
      ...(userId ? { userId } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.taskId ? { taskId: q.taskId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.billable !== undefined ? { isBillable: q.billable } : {}),
      ...(q.from || q.to ? { workDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ description: { contains: q.q, mode: 'insensitive' } }, { task: { title: { contains: q.q, mode: 'insensitive' } } }, { project: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [rows, total, sum] = await Promise.all([
      db.timeEntry.findMany({ where, orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }], include: INCLUDE, ...skipTake(q) }),
      db.timeEntry.count({ where }),
      db.timeEntry.aggregate({ where, _sum: { durationMinutes: true } }),
    ]);
    return { ...paged(rows.map(entryView), total, q), totals: { minutes: sum._sum.durationMinutes ?? 0 } };
  }

  async week(ctx: AuthContext, q: z.infer<typeof weekQuery>) {
    const db = this.db(ctx);
    const tz = await orgTimeZone(db, ctx.orgId);
    const target = q.userId === 'me' || !q.userId ? this.requireUser(ctx) : q.userId;
    if (target !== ctx.userId && !can(ctx, 'timesheet:approve')) throw forbidden('OTHER_USERS_TIME', 'You can only see your own timesheet');
    const weekStart = weekStartOf(q.weekStart ?? todayIn(tz));
    const weekEnd = addDaysStr(weekStart, 6);
    const rows = await db.timeEntry.findMany({
      where: { userId: target, workDate: { gte: toDate(weekStart), lte: toDate(weekEnd) } },
      orderBy: [{ workDate: 'asc' }, { createdAt: 'asc' }],
      include: INCLUDE,
      take: 1000,
    });
    const running = await db.timeEntry.findFirst({ where: { userId: target, startedAt: { not: null }, endedAt: null }, include: INCLUDE });
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return {
      weekStart,
      weekEnd,
      userId: target,
      days: Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i)),
      entries: rows.map(entryView),
      totalMinutes: rows.reduce((s, r) => s + r.durationMinutes, 0),
      billableMinutes: rows.filter((r) => r.isBillable).reduce((s, r) => s + r.durationMinutes, 0),
      statusCounts: byStatus,
      /** Entries the owner may still edit or submit. */
      submittable: rows.filter((r) => (EDITABLE as readonly string[]).includes(r.status) && !isRunning(r)).length,
      timer: running ? entryView(running) : null,
    };
  }

  // ------------------------------------------------------------------ entries
  async create(ctx: AuthContext, b: z.infer<typeof timeEntryCreate>) {
    const userId = this.requireUser(ctx);
    const db = this.db(ctx);
    const { projectId, taskId, billable } = await this.resolveRefs(db, b);
    await this.assertDayCapacity(db, userId, b.workDate, b.durationMinutes);
    const e = await db.timeEntry.create({
      data: { userId, projectId, taskId, workDate: toDate(b.workDate), durationMinutes: b.durationMinutes, description: b.description ?? null, isBillable: b.isBillable ?? billable } as never,
      include: INCLUDE,
    });
    return entryView(e);
  }

  /** Loads an entry the caller owns and may still change. */
  private async editable(ctx: AuthContext, id: string) {
    const db = this.db(ctx);
    const e = await db.timeEntry.findUnique({ where: { id } });
    if (!e) throw notFound('Time entry');
    if (e.userId !== ctx.userId) throw forbidden('NOT_YOUR_ENTRY', 'You can only change your own time entries');
    if (isRunning(e)) throw conflict('TIMER_RUNNING', 'Stop the running timer before editing this entry');
    if (!(EDITABLE as readonly string[]).includes(e.status)) throw conflict('ENTRY_LOCKED', `A ${e.status.toLowerCase()} time entry can no longer be changed`);
    return e;
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof timeEntryPatch>) {
    const db = this.db(ctx);
    const cur = await this.editable(ctx, id);
    const refsTouched = b.projectId !== undefined || b.taskId !== undefined;
    // taskId set: the task decides the project; taskId null: keep/replace the project; only projectId set: the old task no longer applies.
    const wanted = b.taskId ? { projectId: b.projectId ?? null, taskId: b.taskId } : { projectId: b.projectId !== undefined ? b.projectId : cur.projectId, taskId: null };
    const refs = refsTouched ? await this.resolveRefs(db, wanted) : null;
    const workDate = b.workDate ?? dateOnly(cur.workDate)!;
    const minutes = b.durationMinutes ?? cur.durationMinutes;
    if (b.workDate !== undefined || b.durationMinutes !== undefined) await this.assertDayCapacity(db, cur.userId, workDate, minutes, id);
    const res = await db.timeEntry.updateMany({
      where: { id, status: { in: [...EDITABLE] } },
      data: {
        workDate: toDate(workDate), durationMinutes: minutes, description: b.description, isBillable: b.isBillable ?? (refs && b.projectId !== undefined ? refs.billable : undefined),
        ...(refs ? { projectId: refs.projectId, taskId: refs.taskId } : {}), status: 'DRAFT',
      },
    });
    if (!res.count) throw conflict('ENTRY_LOCKED', 'This time entry can no longer be changed');
    return entryView((await db.timeEntry.findUniqueOrThrow({ where: { id }, include: INCLUDE })));
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.db(ctx);
    await this.editable(ctx, id);
    const res = await db.timeEntry.deleteMany({ where: { id, status: { in: [...EDITABLE] } } });
    if (!res.count) throw conflict('ENTRY_LOCKED', 'This time entry can no longer be changed');
  }

  // ------------------------------------------------------------------ approval workflow
  async submit(ctx: AuthContext, b: z.infer<typeof periodBody>) {
    const userId = this.requireUser(ctx);
    if (b.to < b.from) throw badRequest('INVALID_PERIOD', 'The period end is before its start');
    const res = await this.db(ctx).timeEntry.updateMany({
      where: { userId, workDate: { gte: toDate(b.from), lte: toDate(b.to) }, status: { in: [...EDITABLE] }, NOT: { startedAt: { not: null }, endedAt: null } },
      data: { status: 'SUBMITTED' },
    });
    return { submitted: res.count };
  }

  /** Approves submitted entries and snapshots the billing rate (entry > member > project) so later rate changes do not rewrite history. */
  async approve(ctx: AuthContext, ids: string[]) {
    const db = this.db(ctx);
    return db.$transaction(async (tx) => {
      const rows = await tx.timeEntry.findMany({ where: { id: { in: ids }, status: 'SUBMITTED' }, select: { id: true, userId: true, projectId: true, hourlyRate: true } });
      const projectIds = [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))];
      const projects = projectIds.length ? await tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, hourlyRate: true, members: { select: { userId: true, hourlyRate: true } } } }) : [];
      let approved = 0;
      for (const r of rows) {
        const p = projects.find((x) => x.id === r.projectId);
        const rate = r.hourlyRate ?? p?.members.find((m) => m.userId === r.userId)?.hourlyRate ?? p?.hourlyRate ?? null;
        const res = await tx.timeEntry.updateMany({ where: { id: r.id, status: 'SUBMITTED' }, data: { status: 'APPROVED', approvedById: ctx.userId ?? null, approvedAt: new Date(), hourlyRate: rate === null ? null : D(rate) } });
        approved += res.count;
      }
      return { approved, skipped: ids.length - approved };
    });
  }

  async reject(ctx: AuthContext, ids: string[]) {
    const res = await this.db(ctx).timeEntry.updateMany({ where: { id: { in: ids }, status: 'SUBMITTED' }, data: { status: 'REJECTED', approvedById: ctx.userId ?? null, approvedAt: new Date() } });
    return { rejected: res.count, skipped: ids.length - res.count };
  }

  // ------------------------------------------------------------------ timer (one per user, server side)
  async timer(ctx: AuthContext) {
    const userId = this.requireUser(ctx);
    const e = await this.db(ctx).timeEntry.findFirst({ where: { userId, startedAt: { not: null }, endedAt: null }, include: INCLUDE });
    return { timer: e ? entryView(e) : null, now: new Date().toISOString() };
  }

  async startTimer(ctx: AuthContext, b: z.infer<typeof timerStartBody>) {
    const userId = this.requireUser(ctx);
    const db = this.db(ctx);
    const refs = await this.resolveRefs(db, b);
    const now = new Date();
    const tz = await orgTimeZone(db, ctx.orgId);
    return db.$transaction(async (tx) => {
      // Serialise per user: two concurrent starts can never both see "no timer running".
      await advisoryLock(tx, `timer:${ctx.orgId}:${userId}`);
      const running = await tx.timeEntry.findFirst({ where: { userId, startedAt: { not: null }, endedAt: null }, include: INCLUDE });
      if (running) throw conflict('TIMER_ALREADY_RUNNING', 'A timer is already running. Stop it before starting another.', { timer: entryView(running) });
      const e = await tx.timeEntry.create({
        data: { userId, projectId: refs.projectId, taskId: refs.taskId, workDate: toDate(instantToLocal(now, tz).date), startedAt: now, endedAt: null, durationMinutes: 0, description: b.description ?? null, isBillable: b.isBillable ?? refs.billable } as never,
        include: INCLUDE,
      });
      return { timer: entryView(e), now: now.toISOString() };
    }, LOCKED_TX);
  }

  async stopTimer(ctx: AuthContext) {
    const userId = this.requireUser(ctx);
    const db = this.db(ctx);
    return db.$transaction(async (tx) => {
      await advisoryLock(tx, `timer:${ctx.orgId}:${userId}`);
      const running = await tx.timeEntry.findFirst({ where: { userId, startedAt: { not: null }, endedAt: null } });
      if (!running) throw notFound('Running timer');
      const end = new Date();
      const minutes = Math.min(24 * 60, Math.max(1, Math.round((end.getTime() - running.startedAt!.getTime()) / 60_000)));
      const e = await tx.timeEntry.update({ where: { id: running.id }, data: { endedAt: end, durationMinutes: minutes }, include: INCLUDE });
      return entryView(e);
    }, LOCKED_TX);
  }

  async discardTimer(ctx: AuthContext) {
    const userId = this.requireUser(ctx);
    const db = this.db(ctx);
    await db.$transaction(async (tx) => {
      await advisoryLock(tx, `timer:${ctx.orgId}:${userId}`);
      const res = await tx.timeEntry.deleteMany({ where: { userId, startedAt: { not: null }, endedAt: null } });
      if (!res.count) throw notFound('Running timer');
    }, LOCKED_TX);
  }
}
