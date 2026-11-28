import { Inject, Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { paged, skipTake, toDate, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QUEUES, QueueService, type QueueName } from '../queues/queue.service.js';

interface Range {
  from?: string;
  to?: string;
}
const DAY = 86_400_000;

/** `to` is inclusive of the whole day. */
const dateRange = (r: Range, field: string) =>
  r.from || r.to ? { [field]: { ...(r.from ? { gte: toDate(r.from) } : {}), ...(r.to ? { lt: new Date(toDate(r.to).getTime() + DAY) } : {}) } } : {};

const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms).unref())]);

@Injectable()
export class LogsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  async activity(ctx: AuthContext, q: PageQuery & Range & { userId?: string; action?: string; entityType?: string; entityId?: string }) {
    const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
    const where = {
      ...dateRange(q, 'createdAt'),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(contains ? { OR: [{ action: contains }, { entityType: contains }, { entityId: contains }] } : {}),
    };
    const db = this.prisma.tenant(ctx.orgId);
    const [rows, total] = await Promise.all([db.activityLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...skipTake(q) }), db.activityLog.count({ where })]);
    // Resolve actor names (User is global; only ids already present in this org's log are looked up).
    const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    return paged(rows.map((r) => ({ ...r, user: r.userId ? (byId.get(r.userId) ?? null) : null })), total, q);
  }

  async emails(ctx: AuthContext, q: PageQuery & Range & { status?: string; templateKey?: string }) {
    const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
    const where = {
      ...dateRange(q, 'queuedAt'),
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.templateKey ? { templateKey: q.templateKey } : {}),
      ...(contains ? { OR: [{ toEmail: contains }, { subject: contains }] } : {}),
    };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([db.emailLog.findMany({ where, orderBy: [{ queuedAt: 'desc' }, { id: 'desc' }], ...skipTake(q) }), db.emailLog.count({ where })]);
    return paged(items, total, q);
  }

  async jobs(ctx: AuthContext, q: PageQuery & Range & { queue?: string; status?: string; jobName?: string }) {
    const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
    const where = {
      ...dateRange(q, 'createdAt'),
      ...(q.queue ? { queue: q.queue } : {}),
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.jobName ? { jobName: q.jobName } : {}),
      ...(contains ? { OR: [{ jobName: contains }, { error: contains }] } : {}),
    };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.jobLog.findMany({ where, select: { id: true, queue: true, jobName: true, jobId: true, status: true, attempts: true, error: true, startedAt: true, finishedAt: true, durationMs: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...skipTake(q) }),
      db.jobLog.count({ where }),
    ]);
    return paged(items, total, q);
  }

  // ------------------------------------------------------------------ system health
  async health(ctx: AuthContext) {
    type Check = { status: 'ok' | 'down'; latencyMs?: number; error?: string };
    const timed = async (fn: () => Promise<unknown>): Promise<Check> => {
      const t = Date.now();
      try {
        await within(fn(), 3000);
        return { status: 'ok', latencyMs: Date.now() - t };
      } catch (e) {
        return { status: 'down', error: (e as Error).message.slice(0, 120) };
      }
    };

    const database = await timed(() => this.prisma.$queryRaw`SELECT 1`);
    const queuesDisabled = this.env.DISABLE_QUEUES;
    const redis: Check | { status: 'disabled' } = queuesDisabled ? { status: 'disabled' } : await timed(() => this.queues.getConnection().ping());

    const queues: Record<string, { waiting: number; active: number; failed: number; delayed: number; workers: number } | { error: string }> = {};
    // BullMQ queues are shared by all tenants, so their depth is platform-level information.
    if (ctx.isPlatformOrg && !queuesDisabled && redis.status === 'ok') {
      await Promise.all(
        QUEUES.map(async (name: QueueName) => {
          try {
            const q = this.queues.queue(name);
            const [c, workers] = await within(Promise.all([q.getJobCounts('waiting', 'active', 'failed', 'delayed'), q.getWorkers()]), 3000);
            // `workers` = consumers currently connected to the queue (the heartbeat of the worker process).
            queues[name] = { waiting: c.waiting ?? 0, active: c.active ?? 0, failed: c.failed ?? 0, delayed: c.delayed ?? 0, workers: workers.length };
          } catch (e) {
            queues[name] = { error: (e as Error).message.slice(0, 120) };
          }
        }),
      );
    }

    const failedJobsLast24h = database.status === 'ok' ? await this.prisma.tenant(ctx.orgId).jobLog.count({ where: { status: 'FAILED', createdAt: { gte: new Date(Date.now() - DAY) } } }) : null;
    const lastJob = database.status === 'ok' ? await this.prisma.tenant(ctx.orgId).jobLog.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true, status: true } }) : null;
    const worker = { lastJobAt: lastJob?.createdAt.toISOString() ?? null, lastJobStatus: lastJob?.status ?? null };
    const status = database.status === 'down' ? 'down' : redis.status === 'down' ? 'degraded' : 'ok';
    return { status, checkedAt: new Date().toISOString(), checks: { database, redis, queues, failedJobsLast24h, worker } };
  }
}
