import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, notFound } from '../common/errors.js';
import { toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDaysStr, diffDays, instantToLocal, localToInstant } from './tz.js';
import { assertContact, assertMembers, can, dateOnly, orgTimeZone } from './work-common.js';
import type { calendarQuery, eventCreate, eventPatch } from './work.schemas.js';

type EventRow = Prisma.CalendarEventGetPayload<object>;
const MAX_RANGE_DAYS = 62;

interface TimeSpec {
  allDay: boolean;
  startsAt?: string;
  endsAt?: string;
  startDate?: string;
  endDate?: string;
}

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  /** All-day events are stored as [local midnight of the first day, local midnight after the last day) in UTC instants. */
  private resolve(spec: TimeSpec, tz: string): { startsAt: Date; endsAt: Date } {
    if (spec.allDay) {
      if (!spec.startDate) throw badRequest('EVENT_DATES_REQUIRED', 'All-day events need a start date');
      const end = spec.endDate ?? spec.startDate;
      if (end < spec.startDate) throw badRequest('INVALID_EVENT_TIME', 'The event cannot end before it starts');
      return { startsAt: localToInstant(spec.startDate, '00:00', tz), endsAt: localToInstant(addDaysStr(end, 1), '00:00', tz) };
    }
    if (!spec.startsAt || !spec.endsAt) throw badRequest('EVENT_TIMES_REQUIRED', 'Timed events need a start and an end time');
    const startsAt = new Date(spec.startsAt);
    const endsAt = new Date(spec.endsAt);
    if (endsAt < startsAt) throw badRequest('INVALID_EVENT_TIME', 'The event cannot end before it starts');
    return { startsAt, endsAt };
  }

  view(e: EventRow, tz: string) {
    const s = instantToLocal(e.startsAt, tz);
    const lastInstant = e.endsAt > e.startsAt ? new Date(e.endsAt.getTime() - 1) : e.endsAt;
    const en = instantToLocal(lastInstant, tz);
    const endLocal = instantToLocal(e.endsAt, tz);
    return {
      id: e.id, title: e.title, description: e.description, type: e.type, allDay: e.allDay, location: e.location, organizerId: e.organizerId, attendeeUserIds: e.attendeeUserIds, contactId: e.contactId,
      startsAt: e.startsAt, endsAt: e.endsAt, createdAt: e.createdAt, updatedAt: e.updatedAt,
      /** Org-local, end date inclusive. */
      startDate: s.date, endDate: en.date, startTime: e.allDay ? null : s.time, endTime: e.allDay ? null : endLocal.time,
      timezone: tz,
    };
  }

  // ------------------------------------------------------------------ range query (events + task due dates + milestones)
  async range(ctx: AuthContext, q: z.infer<typeof calendarQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const tz = await orgTimeZone(db, ctx.orgId);
    if (q.to < q.from) throw badRequest('INVALID_RANGE', 'The range end is before its start');
    if (diffDays(q.from, q.to) > MAX_RANGE_DAYS) throw badRequest('RANGE_TOO_LARGE', `At most ${MAX_RANGE_DAYS} days can be queried at once`);
    const layers = new Set((q.layers ?? 'events,tasks,milestones').split(','));
    const fromInstant = localToInstant(q.from, '00:00', tz);
    const toInstant = localToInstant(addDaysStr(q.to, 1), '00:00', tz);
    const me = ctx.userId;

    const [events, tasks, milestones] = await Promise.all([
      layers.has('events')
        ? db.calendarEvent.findMany({
            where: {
              startsAt: { lt: toInstant },
              // events end exclusively (an all-day event ends at the next local midnight); zero-length events count by their start
              AND: [{ OR: [{ endsAt: { gt: fromInstant } }, { startsAt: { gte: fromInstant } }] }, ...(q.mine && me ? [{ OR: [{ attendeeUserIds: { has: me } }, { organizerId: me }] }] : [])],
            },
            orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            take: 1000,
          })
        : [],
      layers.has('tasks') && can(ctx, 'task:read')
        ? db.task.findMany({
            where: { dueDate: { gte: toDate(q.from), lte: toDate(q.to) }, ...(q.mine && me ? { assigneeId: me } : {}) },
            orderBy: [{ dueDate: 'asc' }, { priority: 'desc' }, { id: 'asc' }],
            select: { id: true, title: true, status: true, priority: true, dueDate: true, projectId: true, assigneeId: true, project: { select: { id: true, name: true, color: true } } },
            take: 1000,
          })
        : [],
      layers.has('milestones') && can(ctx, 'project:read')
        ? db.milestone.findMany({
            where: { dueDate: { gte: toDate(q.from), lte: toDate(q.to) }, project: { organizationId: ctx.orgId, isArchived: false } },
            orderBy: [{ dueDate: 'asc' }, { sortOrder: 'asc' }],
            select: { id: true, name: true, status: true, dueDate: true, projectId: true, project: { select: { id: true, name: true, code: true, color: true } } },
            take: 500,
          })
        : [],
    ]);
    return {
      timezone: tz,
      from: q.from,
      to: q.to,
      layers: { events: layers.has('events'), tasks: layers.has('tasks') && can(ctx, 'task:read'), milestones: layers.has('milestones') && can(ctx, 'project:read') },
      events: events.map((e) => this.view(e, tz)),
      tasks: tasks.map((t) => ({ ...t, dueDate: dateOnly(t.dueDate) })),
      milestones: milestones.map((m) => ({ ...m, dueDate: dateOnly(m.dueDate) })),
    };
  }

  // ------------------------------------------------------------------ CRUD
  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const e = await db.calendarEvent.findUnique({ where: { id } });
    if (!e) throw notFound('Event');
    return this.view(e, await orgTimeZone(db, ctx.orgId));
  }

  async create(ctx: AuthContext, b: z.infer<typeof eventCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const tz = await orgTimeZone(db, ctx.orgId);
    const allDay = b.allDay ?? false;
    const { startsAt, endsAt } = this.resolve({ allDay, startsAt: b.startsAt, endsAt: b.endsAt, startDate: b.startDate, endDate: b.endDate }, tz);
    const attendees = [...new Set(b.attendeeUserIds ?? [])];
    await assertMembers(db, attendees);
    if (b.contactId) await assertContact(db, b.contactId);
    const e = await db.calendarEvent.create({
      data: { title: b.title, description: b.description ?? null, type: b.type ?? 'MEETING', startsAt, endsAt, allDay, location: b.location ?? null, organizerId: ctx.userId ?? null, attendeeUserIds: attendees, contactId: b.contactId ?? null } as never,
    });
    return this.view(e, tz);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof eventPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.calendarEvent.findUnique({ where: { id } });
    if (!cur) throw notFound('Event');
    const tz = await orgTimeZone(db, ctx.orgId);
    const was = this.view(cur, tz);
    const allDay = b.allDay ?? cur.allDay;
    const timesTouched = b.allDay !== undefined || b.startsAt !== undefined || b.endsAt !== undefined || b.startDate !== undefined || b.endDate !== undefined;
    const sameMode = allDay === cur.allDay;
    const data: Prisma.CalendarEventUncheckedUpdateInput = { title: b.title, description: b.description, type: b.type, location: b.location, contactId: b.contactId };
    if (timesTouched) {
      const t = this.resolve(
        {
          allDay,
          startsAt: b.startsAt ?? (sameMode ? cur.startsAt.toISOString() : undefined),
          endsAt: b.endsAt ?? (sameMode ? cur.endsAt.toISOString() : undefined),
          startDate: b.startDate ?? (sameMode || b.startsAt ? (b.startsAt ? instantToLocal(new Date(b.startsAt), tz).date : was.startDate) : was.startDate),
          endDate: b.endDate ?? (sameMode ? was.endDate : undefined),
        },
        tz,
      );
      Object.assign(data, { allDay, startsAt: t.startsAt, endsAt: t.endsAt });
    }
    if (b.attendeeUserIds) {
      const attendees = [...new Set(b.attendeeUserIds)];
      await assertMembers(db, attendees);
      data.attendeeUserIds = attendees;
    }
    if (b.contactId) await assertContact(db, b.contactId);
    const e = await db.calendarEvent.update({ where: { id }, data });
    return this.view(e, tz);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const res = await db.calendarEvent.deleteMany({ where: { id } });
    if (!res.count) throw notFound('Event');
  }
}
