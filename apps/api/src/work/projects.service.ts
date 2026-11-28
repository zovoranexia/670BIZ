import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertContact, assertMember, can, dateIn, dateOnly, decIn, fmt, loadProject, sortDir, USER_BRIEF } from './work-common.js';
import { todayIn } from './tz.js';
import type { memberBody, memberPatch, milestoneBody, milestonePatch, projectCreate, projectListQuery, projectPatch } from './work.schemas.js';

type ProjectRow = Prisma.ProjectGetPayload<object>;

export const projectView = (p: ProjectRow) => ({
  ...p,
  fixedPrice: fmt(p.fixedPrice),
  hourlyRate: fmt(p.hourlyRate),
  budgetHours: fmt(p.budgetHours),
  budgetAmount: fmt(p.budgetAmount),
  startDate: dateOnly(p.startDate),
  endDate: dateOnly(p.endDate),
});

const milestoneView = (m: Prisma.MilestoneGetPayload<object> & { _count?: { tasks: number } }, doneTasks = 0) => ({
  ...m,
  dueDate: dateOnly(m.dueDate),
  billAmount: fmt(m.billAmount),
  taskCount: m._count?.tasks ?? 0,
  doneTaskCount: doneTasks,
  _count: undefined,
});

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
  ) {}

  // ------------------------------------------------------------------ people (assignee / member pickers)
  async people(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).membership.findMany({ where: { status: 'ACTIVE' }, include: { user: { select: USER_BRIEF } }, orderBy: { createdAt: 'asc' } });
    return { items: rows.map((m) => m.user).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  // ------------------------------------------------------------------ list
  async list(ctx: AuthContext, q: z.infer<typeof projectListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.ProjectWhereInput[] = [];
    if (q.archived !== 'all') and.push({ isArchived: q.archived === 'true' });
    if (q.status) and.push({ status: q.status });
    if (q.billingType) and.push({ billingType: q.billingType });
    if (q.contactId) and.push({ contactId: q.contactId });
    if (q.managerId) and.push({ managerId: q.managerId });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { code: contains }, { contact: { name: contains } }] });
    }
    const where: Prisma.ProjectWhereInput = { AND: and };
    const orderBy = sortDir(q.sort, [{ createdAt: 'desc' }, { id: 'asc' }] as never) as Prisma.ProjectOrderByWithRelationInput[];
    const [rows, total] = await Promise.all([
      db.project.findMany({ where, orderBy, include: { contact: { select: { id: true, name: true } }, manager: { select: USER_BRIEF } }, ...skipTake(q) }),
      db.project.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const [taskGroups, timeGroups] = ids.length
      ? await Promise.all([
          db.task.groupBy({ by: ['projectId', 'status'], where: { projectId: { in: ids }, parentTaskId: null }, _count: { _all: true } }),
          db.timeEntry.groupBy({ by: ['projectId'], where: { projectId: { in: ids }, status: { not: 'REJECTED' } }, _sum: { durationMinutes: true } }),
        ])
      : [[], []];
    const items = rows.map((p) => {
      const mine = taskGroups.filter((g) => g.projectId === p.id);
      const taskTotal = mine.reduce((s, g) => s + g._count._all, 0);
      const taskDone = mine.filter((g) => g.status === 'DONE').reduce((s, g) => s + g._count._all, 0);
      return {
        ...projectView(p),
        taskTotal,
        taskDone,
        progress: taskTotal ? Math.round((taskDone / taskTotal) * 100) : 0,
        loggedMinutes: timeGroups.find((g) => g.projectId === p.id)?._sum.durationMinutes ?? 0,
      };
    });
    return paged(items, total, q);
  }

  // ------------------------------------------------------------------ detail + stats
  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.project.findUnique({
      where: { id },
      include: { contact: { select: { id: true, name: true, email: true } }, manager: { select: USER_BRIEF }, members: { include: { user: { select: USER_BRIEF } }, orderBy: { addedAt: 'asc' } } },
    });
    if (!p) throw notFound('Project');
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true, timezone: true } });
    const today = todayIn(org.timezone || 'Asia/Dili');

    const [taskGroups, timeGroups, upcoming, overdueTasks, invoiced] = await Promise.all([
      db.task.groupBy({ by: ['status'], where: { projectId: id, parentTaskId: null }, _count: { _all: true } }),
      db.timeEntry.groupBy({ by: ['userId', 'hourlyRate', 'isBillable', 'status'], where: { projectId: id, status: { not: 'REJECTED' } }, _sum: { durationMinutes: true } }),
      db.milestone.findMany({ where: { projectId: id, status: 'PENDING' }, orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { sortOrder: 'asc' }], take: 5 }),
      db.task.count({ where: { projectId: id, parentTaskId: null, status: { not: 'DONE' }, dueDate: { lt: toDate(today) } } }),
      can(ctx, 'invoice:read') ? db.invoice.aggregate({ where: { projectId: id, status: { notIn: ['VOID', 'DRAFT'] } }, _sum: { total: true }, _count: { _all: true } }) : Promise.resolve(null),
    ]);

    const tasks: Record<string, number> = { BACKLOG: 0, TODO: 0, IN_PROGRESS: 0, REVIEW: 0, DONE: 0 };
    for (const g of taskGroups) tasks[g.status] = g._count._all;
    const taskTotal = Object.values(tasks).reduce((s, n) => s + n, 0);

    const memberRate = new Map(p.members.map((m) => [m.userId, m.hourlyRate]));
    let logged = 0;
    let billable = 0;
    let billed = 0;
    let amount: Dec = ZERO;
    let unrated = 0;
    for (const g of timeGroups) {
      const mins = g._sum.durationMinutes ?? 0;
      logged += mins;
      if (g.isBillable) billable += mins;
      if (g.status === 'BILLED') billed += mins;
      if (g.isBillable) {
        const rate = g.hourlyRate ?? memberRate.get(g.userId) ?? p.hourlyRate;
        if (rate === null || rate === undefined) unrated += mins;
        else amount = amount.plus(D(mins).times(rate).dividedBy(60));
      }
    }
    const actualAmount = r4(amount);
    const pct = (num: Dec, den: Prisma.Decimal.Value | null) => (den && D(den).gt(0) ? Math.round(num.dividedBy(den).times(1000).toNumber()) / 10 : null);

    return {
      ...projectView(p),
      members: p.members.map((m) => ({ ...m, hourlyRate: fmt(m.hourlyRate) })),
      currencyCode: p.currencyCode ?? org.baseCurrencyCode,
      stats: {
        tasks: { ...tasks, total: taskTotal, overdue: overdueTasks },
        progress: taskTotal ? Math.round((tasks.DONE! / taskTotal) * 100) : 0,
        loggedMinutes: logged,
        billableMinutes: billable,
        billedMinutes: billed,
        unratedMinutes: unrated,
        actualAmount: actualAmount.toFixed(4),
        hoursUsedPct: pct(D(logged).dividedBy(60), p.budgetHours),
        amountUsedPct: pct(actualAmount, p.budgetAmount),
        invoicedTotal: invoiced ? D(invoiced._sum.total ?? 0).toFixed(4) : null,
        invoicedCount: invoiced ? invoiced._count._all : null,
      },
      upcomingMilestones: upcoming.map((m) => milestoneView(m)),
    };
  }

  // ------------------------------------------------------------------ create / update / delete
  private async checkRefs(ctx: AuthContext, db: ReturnType<PrismaService['tenant']>, b: { contactId?: string | null; managerId?: string | null; startDate?: string | null; endDate?: string | null }, current?: { startDate: Date | null; endDate: Date | null }) {
    if (b.contactId) await assertContact(db, b.contactId);
    if (b.managerId) await assertMember(db, b.managerId, 'Manager');
    const start = b.startDate === undefined ? dateOnly(current?.startDate) : b.startDate;
    const end = b.endDate === undefined ? dateOnly(current?.endDate) : b.endDate;
    if (start && end && end < start) throw badRequest('INVALID_DATES', 'End date cannot be before the start date');
  }

  async create(ctx: AuthContext, b: z.infer<typeof projectCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.checkRefs(ctx, db, b);
    const billingType = b.billingType ?? 'NON_BILLABLE';
    if (billingType === 'FIXED_PRICE' && (b.fixedPrice === undefined || b.fixedPrice === null)) throw badRequest('FIXED_PRICE_REQUIRED', 'A fixed-price project needs a fixed price');
    const id = await db.$transaction(async (tx) => {
      const code = b.code ?? (await this.numbering.next(tx as never, ctx.orgId, 'PROJECT'));
      const p = await tx.project.create({
        data: {
          code, name: b.name, description: b.description ?? null, contactId: b.contactId ?? null, status: b.status ?? 'PLANNING', billingType,
          fixedPrice: decIn(b.fixedPrice) ?? null, hourlyRate: decIn(b.hourlyRate) ?? null, budgetHours: decIn(b.budgetHours) ?? null, budgetAmount: decIn(b.budgetAmount) ?? null,
          currencyCode: b.currencyCode ?? null, startDate: dateIn(b.startDate) ?? null, endDate: dateIn(b.endDate) ?? null, managerId: b.managerId ?? null, color: b.color ?? null,
          createdById: ctx.userId ?? null,
        } as never,
        select: { id: true },
      });
      // The manager and the creator are members from day one.
      const people = new Map<string, string>();
      if (ctx.userId) people.set(ctx.userId, 'member');
      if (b.managerId) people.set(b.managerId, 'manager');
      if (people.size) await tx.projectMember.createMany({ data: [...people].map(([userId, role]) => ({ projectId: p.id, userId, role })) });
      return p.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof projectPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await loadProject(db, id);
    await this.checkRefs(ctx, db, b, cur);
    const billingType = b.billingType ?? cur.billingType;
    if (billingType === 'FIXED_PRICE' && (b.fixedPrice === undefined ? cur.fixedPrice : b.fixedPrice) === null) throw badRequest('FIXED_PRICE_REQUIRED', 'A fixed-price project needs a fixed price');
    const data: Prisma.ProjectUncheckedUpdateInput = {
      name: b.name, description: b.description, contactId: b.contactId, status: b.status, billingType: b.billingType, currencyCode: b.currencyCode, managerId: b.managerId, color: b.color, isArchived: b.isArchived,
      code: b.code, fixedPrice: decIn(b.fixedPrice), hourlyRate: decIn(b.hourlyRate), budgetHours: decIn(b.budgetHours), budgetAmount: decIn(b.budgetAmount), startDate: dateIn(b.startDate), endDate: dateIn(b.endDate),
    };
    await db.$transaction(async (tx) => {
      await tx.project.update({ where: { id }, data });
      if (b.managerId && b.managerId !== cur.managerId) {
        await tx.projectMember.upsert({ where: { projectId_userId: { projectId: id, userId: b.managerId } }, create: { projectId: id, userId: b.managerId, role: 'manager' }, update: { role: 'manager' } });
      }
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const [time, invoices, contracts] = await Promise.all([db.timeEntry.count({ where: { projectId: id } }), db.invoice.count({ where: { projectId: id } }), db.contract.count({ where: { projectId: id } })]);
    if (time || invoices || contracts) throw conflict('PROJECT_IN_USE', 'This project has time entries, invoices or contracts. Archive it instead of deleting it.', { timeEntries: time, invoices, contracts });
    await db.$transaction(async (tx) => {
      await tx.task.updateMany({ where: { projectId: id, parentTaskId: { not: null } }, data: { parentTaskId: null } });
      await tx.project.delete({ where: { id } });
    });
  }

  // ------------------------------------------------------------------ members
  private async membersOf(db: ReturnType<PrismaService['tenant']>, projectId: string) {
    const rows = await db.projectMember.findMany({ where: { projectId }, include: { user: { select: USER_BRIEF } }, orderBy: { addedAt: 'asc' } });
    return { id: projectId, members: rows.map((m) => ({ ...m, hourlyRate: fmt(m.hourlyRate) })) };
  }

  async addMember(ctx: AuthContext, id: string, b: z.infer<typeof memberBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    await assertMember(db, b.userId);
    await db.projectMember.create({ data: { projectId: id, userId: b.userId, role: b.role ?? 'member', hourlyRate: decIn(b.hourlyRate) ?? null } as never });
    return this.membersOf(db, id);
  }

  async updateMember(ctx: AuthContext, id: string, userId: string, b: z.infer<typeof memberPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const res = await db.projectMember.updateMany({ where: { projectId: id, userId }, data: { role: b.role, hourlyRate: decIn(b.hourlyRate) } });
    if (!res.count) throw notFound('Project member');
    return this.membersOf(db, id);
  }

  async removeMember(ctx: AuthContext, id: string, userId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await loadProject(db, id);
    if (p.managerId === userId) throw conflict('MEMBER_IS_MANAGER', 'Change the project manager before removing this member');
    const res = await db.projectMember.deleteMany({ where: { projectId: id, userId } });
    if (!res.count) throw notFound('Project member');
  }

  // ------------------------------------------------------------------ milestones
  async milestones(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const rows = await db.milestone.findMany({ where: { projectId: id }, orderBy: [{ sortOrder: 'asc' }, { dueDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }], include: { _count: { select: { tasks: true } }, invoice: { select: { id: true, number: true, status: true } } } });
    const done = rows.length ? await db.task.groupBy({ by: ['milestoneId'], where: { milestoneId: { in: rows.map((r) => r.id) }, status: 'DONE' }, _count: { _all: true } }) : [];
    return { items: rows.map((m) => ({ ...milestoneView(m, done.find((d) => d.milestoneId === m.id)?._count._all ?? 0), invoice: m.invoice })) };
  }

  private async checkInvoiceLink(ctx: AuthContext, db: ReturnType<PrismaService['tenant']>, projectId: string, invoiceId: string) {
    const inv = await db.invoice.findFirst({ where: { id: invoiceId }, select: { id: true, projectId: true, status: true } });
    if (!inv) throw badRequest('INVOICE_NOT_FOUND', 'Invoice not found');
    if (inv.status === 'VOID') throw badRequest('INVOICE_VOID', 'A void invoice cannot be linked');
    if (inv.projectId && inv.projectId !== projectId) throw badRequest('INVOICE_OTHER_PROJECT', 'That invoice belongs to a different project');
  }

  async createMilestone(ctx: AuthContext, id: string, b: z.infer<typeof milestoneBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    if (b.invoiceId) await this.checkInvoiceLink(ctx, db, id, b.invoiceId);
    const last = await db.milestone.aggregate({ where: { projectId: id }, _max: { sortOrder: true } });
    const m = await db.milestone.create({
      data: { projectId: id, name: b.name, description: b.description ?? null, dueDate: dateIn(b.dueDate) ?? null, billAmount: decIn(b.billAmount) ?? null, invoiceId: b.invoiceId ?? null, sortOrder: b.sortOrder ?? (last._max.sortOrder ?? 0) + 1 } as never,
    });
    return milestoneView(m);
  }

  async updateMilestone(ctx: AuthContext, id: string, milestoneId: string, b: z.infer<typeof milestonePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const cur = await db.milestone.findFirst({ where: { id: milestoneId, projectId: id } });
    if (!cur) throw notFound('Milestone');
    if (b.invoiceId) await this.checkInvoiceLink(ctx, db, id, b.invoiceId);
    const data: Prisma.MilestoneUncheckedUpdateInput = { name: b.name, description: b.description, dueDate: dateIn(b.dueDate), billAmount: decIn(b.billAmount), invoiceId: b.invoiceId, sortOrder: b.sortOrder };
    if (b.status && b.status !== cur.status) {
      data.status = b.status;
      data.completedAt = b.status === 'COMPLETED' ? new Date() : null;
    }
    const m = await db.milestone.update({ where: { id: milestoneId }, data });
    return milestoneView(m);
  }

  async removeMilestone(ctx: AuthContext, id: string, milestoneId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    await db.$transaction(async (tx) => {
      const m = await tx.milestone.findFirst({ where: { id: milestoneId, projectId: id }, select: { id: true } });
      if (!m) throw notFound('Milestone');
      await tx.task.updateMany({ where: { milestoneId }, data: { milestoneId: null } });
      await tx.milestone.delete({ where: { id: milestoneId } });
    });
  }

  // ------------------------------------------------------------------ invoices + activity
  async invoices(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const rows = await db.invoice.findMany({
      where: { projectId: id },
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: { id: true, number: true, status: true, issueDate: true, dueDate: true, currencyCode: true, total: true, amountPaid: true, balanceDue: true, contact: { select: { id: true, name: true } } },
    });
    return { items: rows.map((i) => ({ ...i, issueDate: dateOnly(i.issueDate), dueDate: dateOnly(i.dueDate), total: fmt(i.total), amountPaid: fmt(i.amountPaid), balanceDue: fmt(i.balanceDue) })) };
  }

  async activity(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await loadProject(db, id);
    const [tasks, milestones] = await Promise.all([
      db.task.findMany({ where: { projectId: id }, select: { id: true }, take: 1000 }),
      db.milestone.findMany({ where: { projectId: id }, select: { id: true }, take: 500 }),
    ]);
    const ids = [id, ...tasks.map((t) => t.id), ...milestones.map((m) => m.id)];
    const rows = await db.activityLog.findMany({ where: { entityId: { in: ids }, entityType: { in: ['Project', 'Task', 'Milestone'] } }, orderBy: { createdAt: 'desc' }, take: 100 });
    const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users = userIds.length ? await db.membership.findMany({ where: { userId: { in: userIds } }, include: { user: { select: { id: true, name: true } } } }) : [];
    const names = new Map(users.map((m) => [m.userId, m.user.name]));
    return { items: rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entityType, entityId: r.entityId, createdAt: r.createdAt, user: r.userId ? (names.get(r.userId) ?? null) : null })) };
  }
}
