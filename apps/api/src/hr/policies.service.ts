import { Injectable } from '@nestjs/common';
import { Prisma, type HrPolicy } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound, unprocessable } from '../common/errors.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { can, ymd } from './hr-common.js';
import type { policyCreate, policyListQuery, policyPatch } from './hr.schemas.js';

const LIVE = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;

function dto(p: HrPolicy, extra: Record<string, unknown> = {}) {
  return { id: p.id, title: p.title, category: p.category, body: p.body, version: p.version, effectiveDate: ymd(p.effectiveDate), requiresAcknowledgement: p.requiresAcknowledgement, isPublished: p.isPublished, createdAt: p.createdAt, updatedAt: p.updatedAt, ...extra };
}

@Injectable()
export class PoliciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hr: HrContextService,
  ) {}

  private canManage(ctx: AuthContext) {
    return can(ctx, 'hr_policy:manage');
  }

  async list(ctx: AuthContext, q: z.infer<typeof policyListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const manage = this.canManage(ctx);
    const where: Prisma.HrPolicyWhereInput = {
      ...(manage ? (q.published === undefined ? {} : { isPublished: q.published }) : { isPublished: true }),
      ...(q.category ? { category: q.category } : {}),
      ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { category: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([db.hrPolicy.findMany({ where, orderBy: [{ category: 'asc' }, { title: 'asc' }, { id: 'asc' }], ...skipTake(q) }), db.hrPolicy.count({ where })]);
    const me = await this.hr.me(ctx, db);
    const acks = me && rows.length ? await db.policyAcknowledgement.findMany({ where: { employeeId: me.id, policyId: { in: rows.map((r) => r.id) } } }).catch(() => []) : [];
    const ackKey = new Set(acks.map((a) => `${a.policyId}:${a.version}`));
    const headcount = manage ? await db.employee.count({ where: { deletedAt: null, status: { in: [...LIVE] } } }) : 0;
    const counts = manage && rows.length ? await this.prisma.policyAcknowledgement.groupBy({ by: ['policyId', 'version'], where: { policyId: { in: rows.map((r) => r.id) }, employee: { organizationId: ctx.orgId, deletedAt: null, status: { in: [...LIVE] } } }, _count: { _all: true } }) : [];
    return paged(
      rows.map((r) =>
        dto(r, {
          acknowledged: me ? ackKey.has(`${r.id}:${r.version}`) : null,
          ...(manage ? { acknowledgedCount: counts.find((c) => c.policyId === r.id && c.version === r.version)?._count._all ?? 0, headcount } : {}),
        }),
      ),
      total,
      q,
    );
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.hrPolicy.findFirst({ where: { id, ...(this.canManage(ctx) ? {} : { isPublished: true }) } });
    if (!p) throw notFound('Policy');
    const me = await this.hr.me(ctx, db);
    const ack = me ? await db.policyAcknowledgement.findFirst({ where: { policyId: id, employeeId: me.id, version: p.version } }).catch(() => null) : null;
    return dto(p, { acknowledged: me ? !!ack : null, acknowledgedAt: ack?.acknowledgedAt ?? null });
  }

  create(ctx: AuthContext, b: z.infer<typeof policyCreate>) {
    return this.prisma.tenant(ctx.orgId).hrPolicy.create({ data: { title: b.title, category: b.category ?? null, body: b.body, effectiveDate: b.effectiveDate ? toDate(b.effectiveDate) : null, requiresAcknowledgement: b.requiresAcknowledgement, isPublished: b.isPublished } as never }).then((p) => dto(p));
  }

  /** `newVersion` bumps the version (everyone must acknowledge again). The previous text is kept in the audit log. */
  async update(ctx: AuthContext, id: string, b: z.infer<typeof policyPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.hrPolicy.findFirst({ where: { id } });
    if (!cur) throw notFound('Policy');
    const { newVersion, ...rest } = b;
    const data: Prisma.HrPolicyUncheckedUpdateInput = { title: rest.title, category: rest.category, body: rest.body, requiresAcknowledgement: rest.requiresAcknowledgement, isPublished: rest.isPublished };
    if (rest.effectiveDate !== undefined) data.effectiveDate = rest.effectiveDate ? toDate(rest.effectiveDate) : null;
    if (newVersion) data.version = { increment: 1 };
    // Optimistic guard: a concurrent version bump cannot be silently overwritten.
    const done = await db.hrPolicy.updateMany({ where: { id, version: cur.version }, data });
    if (done.count !== 1) throw conflict('POLICY_CHANGED', 'The policy was changed by someone else. Reload and try again.');
    if (newVersion) {
      await this.prisma.activityLog.create({ data: { organizationId: ctx.orgId, userId: ctx.userId, apiKeyId: ctx.apiKeyId, action: 'hr_policy.version', entityType: 'HrPolicy', entityId: id, changes: { before: { version: cur.version, title: cur.title, body: cur.body, effectiveDate: ymd(cur.effectiveDate) } } as Prisma.InputJsonValue, ipAddress: ctx.ip, userAgent: ctx.userAgent } });
    }
    return dto(await db.hrPolicy.findFirstOrThrow({ where: { id } }));
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.hrPolicy.findFirst({ where: { id }, select: { id: true } }))) throw notFound('Policy');
    await db.hrPolicy.delete({ where: { id } });
  }

  /** Earlier versions (before text) recorded when a new version was published. */
  async history(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.hrPolicy.findFirst({ where: { id } });
    if (!cur) throw notFound('Policy');
    const logs = await db.activityLog.findMany({ where: { action: 'hr_policy.version', entityType: 'HrPolicy', entityId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return {
      current: { version: cur.version, title: cur.title, body: cur.body },
      previous: logs.map((l) => ({ at: l.createdAt, ...((l.changes as { before?: object } | null)?.before ?? {}) })),
    };
  }

  /** The signed-in employee acknowledges the CURRENT version. Idempotent. */
  async acknowledge(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const me = await this.hr.requireMe(ctx, db);
    const p = await db.hrPolicy.findFirst({ where: { id, isPublished: true } });
    if (!p) throw notFound('Policy');
    if (!p.requiresAcknowledgement) throw unprocessable('ACK_NOT_REQUIRED', 'This policy does not require acknowledgement');
    await this.prisma.policyAcknowledgement.createMany({ data: [{ policyId: id, employeeId: me.id, version: p.version }], skipDuplicates: true });
    return this.get(ctx, id);
  }

  /** Who has / has not acknowledged the current version. */
  async acknowledgements(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.hrPolicy.findFirst({ where: { id } });
    if (!p) throw notFound('Policy');
    const [emps, acks] = await Promise.all([
      db.employee.findMany({ where: { deletedAt: null, status: { in: [...LIVE] } }, select: { id: true, employeeNo: true, firstName: true, lastName: true }, orderBy: { firstName: 'asc' }, take: 2000 }),
      this.prisma.policyAcknowledgement.findMany({ where: { policyId: id, version: p.version } }),
    ]);
    const at = new Map(acks.map((a) => [a.employeeId, a.acknowledgedAt]));
    const items = emps.map((e) => ({ employeeId: e.id, employeeNo: e.employeeNo, name: `${e.firstName} ${e.lastName}`, acknowledged: at.has(e.id), acknowledgedAt: at.get(e.id) ?? null }));
    return { policyId: id, version: p.version, requiresAcknowledgement: p.requiresAcknowledgement, acknowledged: items.filter((i) => i.acknowledged).length, total: items.length, items };
  }
}
