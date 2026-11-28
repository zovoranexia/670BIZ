import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { departmentBody, departmentPatch, departmentQuery } from './support.schemas.js';
import { TicketsService } from './tickets.service.js';
import { ACTIVE_STATUSES } from './ticket-lifecycle.js';

/**
 * Support departments. The schema has no "default assignee" column, so routing is expressed through
 * department members: tickets created with `autoAssign` go to the least busy member (TicketsService).
 */
@Injectable()
export class DepartmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: TicketsService,
  ) {}

  private async members(orgId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const ok = await this.tickets.assignableUsers(orgId, unique);
    if (ok.length !== unique.length) throw badRequest('INVALID_MEMBER', 'Department members must be active team members who can work tickets');
    return unique;
  }

  async list(ctx: AuthContext, q: z.infer<typeof departmentQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.SupportDepartmentWhereInput = { ...(q.active !== undefined ? { isActive: q.active } : {}), ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}) };
    const [rows, total] = await Promise.all([
      db.supportDepartment.findMany({ where, orderBy: { name: 'asc' }, include: { members: { select: { userId: true } } }, ...skipTake(q) }),
      db.supportDepartment.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const [open, userRows] = await Promise.all([
      ids.length ? db.ticket.groupBy({ by: ['departmentId'], where: { departmentId: { in: ids }, status: { in: [...ACTIVE_STATUSES] as never } }, _count: { _all: true } }) : [],
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => r.members.map((m) => m.userId)))] } }, select: { id: true, name: true, email: true } }),
    ]);
    const openBy = new Map(open.map((o) => [o.departmentId, o._count._all]));
    const byId = new Map(userRows.map((u) => [u.id, u]));
    const items = rows.map(({ members, ...d }) => ({ ...d, members: members.map((m) => byId.get(m.userId)).filter((u): u is NonNullable<typeof u> => !!u), openTickets: openBy.get(d.id) ?? 0 }));
    return paged(items, total, q);
  }

  async create(ctx: AuthContext, b: z.infer<typeof departmentBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (await db.supportDepartment.findFirst({ where: { name: { equals: b.name, mode: 'insensitive' } }, select: { id: true } })) throw conflict('DEPARTMENT_EXISTS', 'A department with this name already exists');
    const memberIds = await this.members(ctx.orgId, b.memberIds);
    const { memberIds: _ignored, ...data } = b;
    const row = await db.supportDepartment.create({ data: { ...data, members: { create: memberIds.map((userId) => ({ userId })) } } as never });
    return this.one(ctx, row.id);
  }

  private async one(ctx: AuthContext, id: string) {
    const r = await this.list(ctx, { page: 1, pageSize: 100 });
    const found = r.items.find((i) => i.id === id);
    if (found) return found;
    const row = await this.prisma.tenant(ctx.orgId).supportDepartment.findUnique({ where: { id } });
    if (!row) throw notFound('Department');
    return { ...row, members: [], openTickets: 0 };
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof departmentPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.supportDepartment.findUnique({ where: { id } });
    if (!cur) throw notFound('Department');
    if (b.name && b.name.toLowerCase() !== cur.name.toLowerCase() && (await db.supportDepartment.findFirst({ where: { name: { equals: b.name, mode: 'insensitive' }, NOT: { id } }, select: { id: true } }))) {
      throw conflict('DEPARTMENT_EXISTS', 'A department with this name already exists');
    }
    const { memberIds, ...data } = b;
    const members = memberIds ? await this.members(ctx.orgId, memberIds) : null;
    await db.supportDepartment.update({ where: { id }, data: { ...data, ...(members ? { members: { deleteMany: {}, create: members.map((userId) => ({ userId })) } } : {}) } as never });
    return this.one(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.supportDepartment.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Department');
    const [tickets, replies] = await Promise.all([db.ticket.count({ where: { departmentId: id } }), db.cannedReply.count({ where: { departmentId: id } })]);
    if (tickets || replies) throw conflict('DEPARTMENT_IN_USE', 'This department has tickets or canned replies. Deactivate it instead of deleting it.', { tickets, cannedReplies: replies });
    await db.supportDepartment.delete({ where: { id } });
  }
}
