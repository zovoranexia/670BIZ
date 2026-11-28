import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import { assertSafeWebhookUrl } from '../webhooks/url-guard.js';

/** Never includes secretCiphertext. */
const SAFE = { id: true, url: true, description: true, events: true, isActive: true, failureCount: true, disabledAt: true, createdById: true, createdAt: true, updatedAt: true } as const;
const MAX_ENDPOINTS = 25;

@Injectable()
export class WebhookEndpointsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly dispatcher: WebhookDispatcher,
    private readonly queues: QueueService,
  ) {}

  /** Production: https only and no private targets (the env override is for dev/test). */
  private async checkUrl(url: string): Promise<string> {
    const prod = this.env.NODE_ENV === 'production';
    const { url: parsed } = await assertSafeWebhookUrl(url, this.env.ALLOW_PRIVATE_WEBHOOK_TARGETS && !prod, { requireHttps: prod });
    return parsed.toString();
  }

  private normalizeEvents(events: string[]): string[] {
    return events.includes('*') ? ['*'] : [...new Set(events)];
  }

  list(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).webhookEndpoint.findMany({ select: SAFE, orderBy: { createdAt: 'desc' } });
  }

  async get(ctx: AuthContext, id: string) {
    const ep = await this.prisma.tenant(ctx.orgId).webhookEndpoint.findUnique({ where: { id }, select: SAFE });
    if (!ep) throw notFound('Webhook endpoint');
    return ep;
  }

  /** The signing secret is returned ONCE, here; afterwards only the AES-GCM ciphertext exists. */
  async create(ctx: AuthContext, b: { url: string; description?: string | null; events: string[]; isActive: boolean }) {
    const db = this.prisma.tenant(ctx.orgId);
    if ((await db.webhookEndpoint.count()) >= MAX_ENDPOINTS) throw conflict('WEBHOOK_LIMIT', `At most ${MAX_ENDPOINTS} webhook endpoints per organization`);
    const url = await this.checkUrl(b.url);
    const secret = `whsec_${this.crypto.token(32)}`;
    const ep = await db.webhookEndpoint.create({
      data: { url, description: b.description ?? null, events: this.normalizeEvents(b.events), isActive: b.isActive, secretCiphertext: this.crypto.encrypt(secret), keyVersion: this.crypto.keyVersion, createdById: ctx.userId } as never,
      select: SAFE,
    });
    return { ...ep, secret };
  }

  async update(ctx: AuthContext, id: string, b: { url?: string; description?: string | null; events?: string[]; isActive?: boolean }) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.webhookEndpoint.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Webhook endpoint');
    const data: Record<string, unknown> = {};
    if (b.url !== undefined) data.url = await this.checkUrl(b.url);
    if (b.description !== undefined) data.description = b.description;
    if (b.events) data.events = this.normalizeEvents(b.events);
    if (b.isActive !== undefined) {
      data.isActive = b.isActive;
      if (b.isActive) Object.assign(data, { disabledAt: null, failureCount: 0 }); // manual re-enable clears the auto-disable
    }
    return db.webhookEndpoint.update({ where: { id }, data: data as never, select: SAFE });
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.webhookEndpoint.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Webhook endpoint');
    await db.webhookEndpoint.delete({ where: { id } });
  }

  /** Sends a `ping` through the normal dispatcher path (so it exercises signing, retries and the delivery log). */
  async test(ctx: AuthContext, id: string) {
    const ep = await this.get(ctx, id);
    if (!ep.isActive || ep.disabledAt) throw conflict('ENDPOINT_INACTIVE', 'Enable the endpoint before sending a test');
    const eventId = `ping:${id}:${randomUUID()}`;
    const deliveries = await this.dispatcher.emitTo(ctx.orgId, id, 'ping', { message: 'Test event from 670Biz', endpointId: id }, eventId);
    return { eventId, deliveries };
  }

  async deliveries(ctx: AuthContext, q: PageQuery & { status?: string; endpointId?: string }) {
    const where = { ...(q.status ? { status: q.status as never } : {}), ...(q.endpointId ? { endpointId: q.endpointId } : {}) };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.webhookDelivery.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { endpoint: { select: { id: true, url: true } } }, ...skipTake(q) }),
      db.webhookDelivery.count({ where }),
    ]);
    return paged(items, total, q);
  }

  /**
   * Manual retry of a FAILED / EXHAUSTED delivery (same event id, so receivers de-duplicate). The status flip is a
   * compare-and-set, so a double click queues one attempt only.
   */
  async retryDelivery(ctx: AuthContext, deliveryId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const d = await db.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: { select: { isActive: true, disabledAt: true } } } });
    if (!d) throw notFound('Webhook delivery');
    if (d.status !== 'FAILED' && d.status !== 'EXHAUSTED') throw conflict('DELIVERY_NOT_RETRYABLE', 'Only failed deliveries can be retried');
    if (!d.endpoint.isActive || d.endpoint.disabledAt) throw conflict('ENDPOINT_INACTIVE', 'Enable the endpoint before retrying');
    const claimed = await db.webhookDelivery.updateMany({ where: { id: deliveryId, status: { in: ['FAILED', 'EXHAUSTED'] } }, data: { status: 'PENDING', nextAttemptAt: null } });
    if (claimed.count !== 1) throw conflict('DELIVERY_NOT_RETRYABLE', 'Only failed deliveries can be retried');
    await this.queues.add('webhooks', 'deliver', { deliveryId }, { attempts: 8, backoff: { type: 'exponential', delay: 10_000 } });
    return { id: deliveryId, status: 'PENDING' as const };
  }

  async endpointDeliveries(ctx: AuthContext, id: string, q: PageQuery & { status?: string }) {
    await this.get(ctx, id);
    return this.deliveries(ctx, { ...q, endpointId: id });
  }
}
