import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { backupBody, hostingPatch, hostingQuery, instanceBody, instancePatch } from './licensing.schemas.js';
import { plain } from './licensing.util.js';

type InstanceInput = Partial<z.infer<typeof instanceBody>>;

/** Maps validated input to Prisma data: percentages -> Decimal, explicit nulls clear the column. */
function instanceData(b: InstanceInput): Prisma.HostedInstanceUncheckedUpdateInput {
  const dec = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : D(v));
  const { uptimePercent30d, diskUsagePercent, cpuPercent, memoryPercent, metrics, ...rest } = b;
  return {
    ...rest,
    uptimePercent30d: dec(uptimePercent30d), diskUsagePercent: dec(diskUsagePercent), cpuPercent: dec(cpuPercent), memoryPercent: dec(memoryPercent),
    ...(metrics === undefined ? {} : { metrics: metrics === null ? Prisma.DbNull : (metrics as Prisma.InputJsonValue) }),
  };
}

/** Managed-hosting backoffice: subscriptions, the monitored instance, backups. Status changes emit `hosting.status_changed`. */
@Injectable()
export class HostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  private statusEvent(orgId: string, scope: 'subscription' | 'instance', id: string, subscriptionId: string, from: string, to: string, at: Date) {
    return this.webhooks.emit(orgId, 'hosting.status_changed', { scope, id, subscriptionId, from, to }, `hosting.status_changed:${scope}:${id}:${from}>${to}:${at.getTime()}`);
  }

  async list(ctx: AuthContext, q: z.infer<typeof hostingQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.HostingSubscriptionWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }, { customDomain: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.hostingSubscription.findMany({ where, orderBy: { createdAt: 'desc' }, include: { contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true } }, instance: true }, ...skipTake(q as PageQuery) }),
      db.hostingSubscription.count({ where }),
    ]);
    return plain(paged(items, total, q as PageQuery));
  }

  async get(ctx: AuthContext, id: string) {
    const sub = await this.prisma.tenant(ctx.orgId).hostingSubscription.findUnique({
      where: { id },
      include: {
        contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true } }, order: { select: { id: true, number: true, projectId: true } },
        recurringInvoice: { select: { id: true, status: true, nextRunDate: true, frequency: true } }, instance: { include: { backups: { orderBy: { takenAt: 'desc' }, take: 20 } } },
      },
    });
    if (!sub) throw notFound('Hosting subscription');
    return plain(sub);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof hostingPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const sub = await db.hostingSubscription.findUnique({ where: { id } });
    if (!sub) throw notFound('Hosting subscription');
    // Cancelling also cancels the recurring hosting invoice; bringing the subscription back would leave an ACTIVE
    // subscription that is never billed again, so a cancelled subscription is final (like a revoked license).
    if (sub.status === 'CANCELLED' && b.status && b.status !== 'CANCELLED') throw conflict('SUBSCRIPTION_CANCELLED', 'A cancelled subscription cannot be reactivated; create a new order instead');
    const data: Prisma.HostingSubscriptionUncheckedUpdateInput = { ...b };
    const changed = b.status && b.status !== sub.status;
    if (changed && b.status === 'CANCELLED') {
      data.cancelledAt = new Date();
      if (sub.recurringInvoiceId) await db.recurringInvoice.updateMany({ where: { id: sub.recurringInvoiceId, status: { in: ['ACTIVE', 'PAUSED'] } }, data: { status: 'CANCELLED' } });
    }
    const updated = await db.hostingSubscription.update({ where: { id }, data });
    if (changed) await this.statusEvent(ctx.orgId, 'subscription', id, id, sub.status, updated.status, updated.updatedAt);
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ instance

  async createInstance(ctx: AuthContext, subscriptionId: string, b: z.infer<typeof instanceBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const sub = await db.hostingSubscription.findUnique({ where: { id: subscriptionId }, include: { instance: { select: { id: true } } } });
    if (!sub) throw notFound('Hosting subscription');
    if (sub.instance) throw conflict('INSTANCE_EXISTS', 'This subscription already has an instance');
    const inst = await db.hostedInstance.create({ data: { subscriptionId, ...(instanceData(b) as object), name: b.name } as never });
    await this.afterInstanceStatus(ctx.orgId, sub.id, inst.id, 'PROVISIONING', inst.status, inst.updatedAt);
    return this.get(ctx, subscriptionId);
  }

  async updateInstance(ctx: AuthContext, subscriptionId: string, b: z.infer<typeof instancePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const inst = await db.hostedInstance.findFirst({ where: { subscriptionId } });
    if (!inst) throw notFound('Instance');
    const updated = await db.hostedInstance.update({ where: { id: inst.id }, data: instanceData(b) });
    await this.afterInstanceStatus(ctx.orgId, subscriptionId, inst.id, inst.status, updated.status, updated.updatedAt);
    return this.get(ctx, subscriptionId);
  }

  /** Instance status change: notify; the first time it goes ONLINE the subscription (and its order) become ACTIVE. */
  private async afterInstanceStatus(orgId: string, subscriptionId: string, instanceId: string, from: string, to: string, at: Date) {
    if (from === to) return;
    await this.statusEvent(orgId, 'instance', instanceId, subscriptionId, from, to, at);
    if (to !== 'ONLINE') return;
    const db = this.prisma.tenant(orgId);
    const sub = await db.hostingSubscription.findUnique({ where: { id: subscriptionId } });
    if (!sub || sub.status !== 'PROVISIONING') return;
    const updated = await db.hostingSubscription.update({ where: { id: sub.id }, data: { status: 'ACTIVE' } });
    if (sub.orderId) await db.licenseOrder.updateMany({ where: { id: sub.orderId, status: 'PROVISIONING' }, data: { status: 'ACTIVE' } });
    await this.statusEvent(orgId, 'subscription', sub.id, sub.id, 'PROVISIONING', 'ACTIVE', updated.updatedAt);
  }

  async addBackup(ctx: AuthContext, subscriptionId: string, b: z.infer<typeof backupBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const inst = await db.hostedInstance.findFirst({ where: { subscriptionId } });
    if (!inst) throw notFound('Instance');
    const takenAt = b.takenAt ?? new Date();
    const backup = await db.instanceBackup.create({
      data: { instanceId: inst.id, status: b.status, takenAt, sizeBytes: b.sizeBytes === undefined ? undefined : BigInt(b.sizeBytes), storageKey: b.storageKey, retentionUntil: b.retentionUntil, error: b.error },
    });
    if (b.status === 'SUCCESS' && (!inst.lastBackupAt || inst.lastBackupAt < takenAt)) await db.hostedInstance.update({ where: { id: inst.id }, data: { lastBackupAt: takenAt } });
    return plain(backup);
  }
}
