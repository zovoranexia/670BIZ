import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDaysStr, todayIn } from './tz.js';
import { advisoryLock, assertMember, assertProject, can, dateIn, dateOnly, orgTimeZone, USER_BRIEF, type Db } from './work-common.js';
import type { commentBody, taskBoardQuery, taskCreate, taskListQuery, taskMoveBody, taskPatch } from './work.schemas.js';
import { TASK_STATUS } from './work.schemas.js';

type TaskStatus = (typeof TASK_STATUS)[number];
const GAP = 1024;
const MIN_GAP = 1e-6;

const INCLUDE = {
  assignee: { select: USER_BRIEF },
  project: { select: { id: true, code: true, name: true, color: true } },
  milestone: { select: { id: true, name: true } },
  _count: { select: { subtasks: true, comments: true } },
} satisfies Prisma.TaskInclude;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof INCLUDE }>;

const view = (t: TaskRow, doneSubtasks = 0) => ({
  ...t,
  startDate: dateOnly(t.startDate),
  dueDate: dateOnly(t.dueDate),
  subtaskCount: t._count.subtasks,
  doneSubtaskCount: doneSubtasks,
  commentCount: t._count.comments,
  _count: undefined,
});

/** completedAt is set exactly when a task is DONE and cleared otherwise (invariant: completedAt != null  <=>  status = DONE). */
export const completionPatch = (prev: TaskStatus | null, next: TaskStatus): { completedAt?: Date | null } =>
  next === 'DONE' ? (prev === 'DONE' ? {} : { completedAt: new Date() }) : { completedAt: null };

@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

  private db(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId);
  }

  private async withSubtaskDone(db: Db, rows: TaskRow[]) {
    const ids = rows.filter((r) => r._count.subtasks > 0).map((r) => r.id);
    const done = ids.length ? await db.task.groupBy({ by: ['parentTaskId'], where: { parentTaskId: { in: ids }, status: 'DONE' }, _count: { _all: true } }) : [];
    return rows.map((r) => view(r, done.find((d) => d.parentTaskId === r.id)?._count._all ?? 0));
  }

  private who(ctx: AuthContext, v: string | undefined) {
    return v === 'me' ? (ctx.userId ?? '__none__') : v;
  }

  private async filters(ctx: AuthContext, q: { projectId?: string; milestoneId?: string; assigneeId?: string; priority?: string; label?: string; q?: string }): Promise<Prisma.TaskWhereInput[]> {
    const and: Prisma.TaskWhereInput[] = [];
    if (q.projectId) and.push({ projectId: q.projectId });
    if (q.milestoneId) and.push({ milestoneId: q.milestoneId });
    if (q.assigneeId) and.push({ assigneeId: this.who(ctx, q.assigneeId) });
    if (q.priority) and.push({ priority: q.priority as never });
    if (q.label) and.push({ labels: { has: q.label } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ title: contains }, { description: contains }, { project: { name: contains } }] });
    }
    return and;
  }

  // ------------------------------------------------------------------ list / board
  async list(ctx: AuthContext, q: z.infer<typeof taskListQuery>) {
    const db = this.db(ctx);
    const and = await this.filters(ctx, q);
    if (q.parentTaskId) and.push({ parentTaskId: q.parentTaskId });
    else if (!q.includeSubtasks) and.push({ parentTaskId: null });
    if (q.unassigned) and.push({ assigneeId: null });
    if (q.status) {
      const statuses = q.status.split(',').filter((s): s is TaskStatus => (TASK_STATUS as readonly string[]).includes(s));
      if (!statuses.length) throw badRequest('INVALID_STATUS', 'Unknown task status');
      and.push({ status: { in: statuses } });
    }
    if (q.due) {
      const today = todayIn(await orgTimeZone(db, ctx.orgId));
      if (q.due === 'overdue') and.push({ dueDate: { lt: toDate(today) }, status: { not: 'DONE' } });
      else if (q.due === 'today') and.push({ dueDate: toDate(today) });
      else if (q.due === 'week') and.push({ dueDate: { gte: toDate(today), lte: toDate(addDaysStr(today, 7)) } });
      else and.push({ dueDate: null });
    }
    const [key, dir] = (q.sort ?? '').split(':') as [string, 'asc' | 'desc'];
    const orderBy: Prisma.TaskOrderByWithRelationInput[] = !q.sort
      ? [{ dueDate: { sort: 'asc', nulls: 'last' } }, { priority: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }]
      : [key === 'dueDate' ? { dueDate: { sort: dir, nulls: 'last' } } : ({ [key]: dir } as Prisma.TaskOrderByWithRelationInput), { id: 'asc' }];
    const where = { AND: and };
    const [rows, total] = await Promise.all([db.task.findMany({ where, orderBy, include: INCLUDE, ...skipTake(q) }), db.task.count({ where })]);
    return paged(await this.withSubtaskDone(db, rows), total, q);
  }

  async board(ctx: AuthContext, q: z.infer<typeof taskBoardQuery>) {
    const db = this.db(ctx);
    const and = await this.filters(ctx, q);
    and.push({ parentTaskId: null });
    const base: Prisma.TaskWhereInput = { AND: and };
    const recentDone = new Date(Date.now() - 30 * 86_400_000);
    const counts = await db.task.groupBy({ by: ['status'], where: base, _count: { _all: true } });
    const columns: Record<string, unknown[]> = {};
    await Promise.all(
      TASK_STATUS.map(async (s) => {
        const where: Prisma.TaskWhereInput = s === 'DONE' && !q.includeOldDone ? { AND: [base, { status: s }, { completedAt: { gte: recentDone } }] } : { AND: [base, { status: s }] };
        const rows = await db.task.findMany({ where, orderBy: s === 'DONE' ? [{ completedAt: 'desc' }, { id: 'asc' }] : [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], include: INCLUDE, take: 200 });
        columns[s] = await this.withSubtaskDone(db, rows);
      }),
    );
    return { columns, totals: Object.fromEntries(TASK_STATUS.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])) };
  }

  // ------------------------------------------------------------------ detail
  async get(ctx: AuthContext, id: string) {
    const db = this.db(ctx);
    const t = await db.task.findUnique({ where: { id }, include: { ...INCLUDE, reporter: { select: USER_BRIEF }, parent: { select: { id: true, title: true } } } });
    if (!t) throw notFound('Task');
    const [subtasks, comments, logged] = await Promise.all([
      db.task.findMany({ where: { parentTaskId: id }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: { id: true, title: true, status: true, assigneeId: true, dueDate: true, assignee: { select: USER_BRIEF } } }),
      db.taskComment.findMany({ where: { taskId: id }, orderBy: { createdAt: 'asc' }, include: { user: { select: USER_BRIEF } }, take: 500 }),
      db.timeEntry.aggregate({ where: { taskId: id }, _sum: { durationMinutes: true } }),
    ]);
    return {
      ...view(t, subtasks.filter((s) => s.status === 'DONE').length),
      subtasks: subtasks.map((s) => ({ ...s, dueDate: dateOnly(s.dueDate) })),
      comments,
      loggedMinutes: logged._sum.durationMinutes ?? 0,
    };
  }

  // ------------------------------------------------------------------ create / update / delete
  private async checkRefs(db: Db, o: { projectId?: string | null; milestoneId?: string | null; assigneeId?: string | null }) {
    if (o.projectId) await assertProject(db, o.projectId);
    if (o.assigneeId) await assertMember(db, o.assigneeId, 'Assignee');
    if (o.milestoneId) {
      if (!o.projectId) throw badRequest('MILESTONE_NEEDS_PROJECT', 'A milestone can only be set on a task that belongs to a project');
      const m = await db.milestone.findFirst({ where: { id: o.milestoneId, projectId: o.projectId }, select: { id: true } });
      if (!m) throw badRequest('MILESTONE_NOT_FOUND', 'Milestone not found in this project');
    }
  }

  /** Position that puts a task at the bottom of its column. */
  private async bottom(db: Db, status: TaskStatus, excludeId?: string): Promise<number> {
    const last = await db.task.aggregate({ where: { status, ...(excludeId ? { id: { not: excludeId } } : {}) }, _max: { position: true } });
    return (last._max.position ?? 0) + GAP;
  }

  async create(ctx: AuthContext, b: z.infer<typeof taskCreate>) {
    const db = this.db(ctx);
    const status: TaskStatus = b.status ?? 'TODO';
    let projectId = b.projectId ?? null;
    let milestoneId = b.milestoneId ?? null;
    if (b.parentTaskId) {
      const parent = await db.task.findFirst({ where: { id: b.parentTaskId }, select: { id: true, projectId: true, milestoneId: true, parentTaskId: true } });
      if (!parent) throw badRequest('PARENT_NOT_FOUND', 'Parent task not found');
      if (parent.parentTaskId) throw badRequest('SUBTASK_DEPTH', 'Subtasks cannot have their own subtasks');
      projectId = parent.projectId;
      milestoneId = parent.milestoneId;
    }
    await this.checkRefs(db, { projectId, milestoneId, assigneeId: b.assigneeId });
    if (b.startDate && b.dueDate && b.dueDate < b.startDate) throw badRequest('INVALID_DATES', 'Due date cannot be before the start date');
    const id = await db.$transaction(async (tx) => {
      await advisoryLock(tx, `task-col:${ctx.orgId}:${status}`);
      const t = await tx.task.create({
        data: {
          title: b.title, description: b.description ?? null, projectId, milestoneId, parentTaskId: b.parentTaskId ?? null, status, priority: b.priority ?? 'MEDIUM',
          assigneeId: b.assigneeId ?? null, reporterId: ctx.userId ?? null, startDate: dateIn(b.startDate) ?? null, dueDate: dateIn(b.dueDate) ?? null,
          estimateMinutes: b.estimateMinutes ?? null, labels: [...new Set(b.labels ?? [])], position: await this.bottom(tx, status), ...completionPatch(null, status),
        } as never,
        select: { id: true },
      });
      return t.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof taskPatch>) {
    const db = this.db(ctx);
    const cur = await db.task.findUnique({ where: { id }, select: { id: true, status: true, projectId: true, milestoneId: true, parentTaskId: true, startDate: true, dueDate: true } });
    if (!cur) throw notFound('Task');
    const isSub = !!cur.parentTaskId;
    if (isSub && (b.projectId !== undefined || b.milestoneId !== undefined || b.parentTaskId !== undefined)) {
      // A subtask always lives in its parent's project; only detaching it (parentTaskId: null) is allowed.
      if (b.parentTaskId !== null) throw badRequest('SUBTASK_LOCKED', 'A subtask follows its parent task; move the parent instead');
    }
    if (b.parentTaskId) {
      if (b.parentTaskId === id) throw badRequest('SUBTASK_DEPTH', 'A task cannot be its own parent');
      const parent = await db.task.findFirst({ where: { id: b.parentTaskId }, select: { parentTaskId: true, projectId: true, milestoneId: true } });
      if (!parent) throw badRequest('PARENT_NOT_FOUND', 'Parent task not found');
      if (parent.parentTaskId || (await db.task.count({ where: { parentTaskId: id } }))) throw badRequest('SUBTASK_DEPTH', 'Subtasks cannot have their own subtasks');
      b = { ...b, projectId: parent.projectId, milestoneId: parent.milestoneId };
    }
    const projectId = b.projectId === undefined ? cur.projectId : b.projectId;
    // changing project drops a milestone that belongs to the old project
    const milestoneId = b.milestoneId !== undefined ? b.milestoneId : b.projectId !== undefined && b.projectId !== cur.projectId ? null : cur.milestoneId;
    await this.checkRefs(db, { projectId: b.projectId, assigneeId: b.assigneeId });
    if (milestoneId && (b.milestoneId !== undefined || b.parentTaskId)) await this.checkRefs(db, { projectId, milestoneId });
    const start = b.startDate === undefined ? dateOnly(cur.startDate) : b.startDate;
    const due = b.dueDate === undefined ? dateOnly(cur.dueDate) : b.dueDate;
    if (start && due && due < start) throw badRequest('INVALID_DATES', 'Due date cannot be before the start date');

    await db.$transaction(async (tx) => {
      const data: Prisma.TaskUncheckedUpdateInput = {
        title: b.title, description: b.description, projectId: b.projectId, parentTaskId: b.parentTaskId, priority: b.priority, assigneeId: b.assigneeId, estimateMinutes: b.estimateMinutes,
        startDate: dateIn(b.startDate), dueDate: dateIn(b.dueDate), labels: b.labels ? [...new Set(b.labels)] : undefined,
      };
      if (b.milestoneId !== undefined || (b.projectId !== undefined && b.projectId !== cur.projectId)) data.milestoneId = milestoneId;
      if (b.status && b.status !== cur.status) {
        await advisoryLock(tx, `task-col:${ctx.orgId}:${b.status}`);
        Object.assign(data, { status: b.status, position: await this.bottom(tx, b.status, id), ...completionPatch(cur.status, b.status) });
      }
      await tx.task.update({ where: { id }, data });
      if (b.projectId !== undefined && b.projectId !== cur.projectId) await tx.task.updateMany({ where: { parentTaskId: id }, data: { projectId: b.projectId, milestoneId: data.milestoneId as string | null } });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.db(ctx);
    const t = await db.task.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw notFound('Task');
    await db.$transaction(async (tx) => {
      const subs = await tx.task.findMany({ where: { parentTaskId: id }, select: { id: true } });
      const ids = [id, ...subs.map((s) => s.id)];
      const locked = await tx.timeEntry.count({ where: { taskId: { in: ids }, status: { notIn: ['DRAFT', 'REJECTED'] } } });
      if (locked) throw conflict('TASK_HAS_LOCKED_TIME', 'This task has submitted, approved or billed time and cannot be deleted. Mark it done instead.');
      await tx.timeEntry.updateMany({ where: { taskId: { in: ids } }, data: { taskId: null } });
      await tx.task.deleteMany({ where: { id: { in: subs.map((s) => s.id) } } });
      await tx.task.delete({ where: { id } });
    });
  }

  // ------------------------------------------------------------------ Kanban move (fractional position)
  /** Re-spaces a column to even gaps (rare: only when repeated inserts exhaust float precision). */
  private async renormalize(tx: Db, status: TaskStatus, excludeId: string) {
    const rows = await tx.task.findMany({ where: { status, id: { not: excludeId } }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    for (let i = 0; i < rows.length; i++) await tx.task.update({ where: { id: rows[i]!.id }, data: { position: (i + 1) * GAP } });
  }

  async move(ctx: AuthContext, id: string, b: z.infer<typeof taskMoveBody>) {
    const db = this.db(ctx);
    await db.$transaction(async (tx) => {
      // One mover per column at a time: positions are computed from neighbours, so serialise.
      await advisoryLock(tx, `task-col:${ctx.orgId}:${b.status}`);
      const cur = await tx.task.findUnique({ where: { id }, select: { id: true, status: true, parentTaskId: true } });
      if (!cur) throw notFound('Task');
      const column = (extra: Prisma.TaskWhereInput = {}): Prisma.TaskWhereInput => ({ status: b.status, id: { not: id }, ...extra });
      const pick = async (anchorId?: string) => (anchorId && anchorId !== id ? tx.task.findFirst({ where: column({ id: anchorId }), select: { id: true, position: true } }) : null);

      const compute = async (): Promise<number> => {
        let prev = await pick(b.afterId);
        let next = await pick(b.beforeId);
        if (b.afterId && !prev && !b.beforeId) next = null; // stale anchor: fall through to "bottom"
        if (prev && !next && !b.beforeId) {
          next = await tx.task.findFirst({ where: column({ position: { gt: prev.position } }), orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true, position: true } });
        }
        if (next && !prev && !b.afterId) {
          prev = await tx.task.findFirst({ where: column({ position: { lt: next.position } }), orderBy: [{ position: 'desc' }, { id: 'desc' }], select: { id: true, position: true } });
        }
        if (prev && next && prev.position >= next.position) next = null; // inconsistent anchors: place after `prev`
        if (prev && next) return (prev.position + next.position) / 2;
        if (prev) return prev.position + GAP;
        if (next) return next.position - GAP;
        return this.bottom(tx, b.status, id);
      };

      let position = await compute();
      const neighbours = await tx.task.findMany({ where: column({ position: { gte: position - MIN_GAP, lte: position + MIN_GAP } }), select: { id: true }, take: 1 });
      if (neighbours.length) {
        await this.renormalize(tx, b.status, id);
        position = await compute();
      }
      await tx.task.update({ where: { id }, data: { status: b.status, position, ...completionPatch(cur.status, b.status) } });
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ comments
  async addComment(ctx: AuthContext, id: string, b: z.infer<typeof commentBody>) {
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'Comments need a signed-in user');
    const db = this.db(ctx);
    const t = await db.task.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw notFound('Task');
    const c = await db.taskComment.create({ data: { taskId: id, userId: ctx.userId, body: b.body }, include: { user: { select: USER_BRIEF } } });
    return { ...c, taskId: id };
  }

  async removeComment(ctx: AuthContext, id: string, commentId: string) {
    const db = this.db(ctx);
    const t = await db.task.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw notFound('Task');
    const c = await db.taskComment.findFirst({ where: { id: commentId, taskId: id } });
    if (!c) throw notFound('Comment');
    if (c.userId !== ctx.userId && !can(ctx, 'task:delete')) throw forbidden('NOT_COMMENT_AUTHOR', 'Only the author or someone who can delete tasks may remove a comment');
    await db.taskComment.delete({ where: { id: commentId } });
  }
}
