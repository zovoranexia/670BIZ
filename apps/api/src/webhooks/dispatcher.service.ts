import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';

/**
 * Outgoing webhooks: fans an event out to every active endpoint subscribed to it.
 * One WebhookDelivery row per endpoint (unique per endpoint+eventId, so a retry of
 * the emitting code never double-sends), then a BullMQ job performs the HTTP call
 * with HMAC signing and exponential retries (see workers/webhook.worker.ts).
 */
@Injectable()
export class WebhookDispatcher {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  /** Deliver one event to ONE endpoint regardless of its subscription list (used by the "send test" button). */
  async emitTo(organizationId: string, endpointId: string, event: string, data: Record<string, unknown>, eventId: string): Promise<number> {
    const ep = await this.prisma.webhookEndpoint.findFirst({ where: { id: endpointId, organizationId, isActive: true, disabledAt: null }, select: { id: true } });
    if (!ep) return 0;
    const payload = { id: eventId, type: event, createdAt: new Date().toISOString(), organizationId, data };
    const d = await this.prisma.webhookDelivery.create({ data: { organizationId, endpointId: ep.id, eventId, event, payload: payload as never } });
    await this.queues.add('webhooks', 'deliver', { deliveryId: d.id }, { attempts: 8, backoff: { type: 'exponential', delay: 10_000 } });
    return 1;
  }

  /** `eventId` must be stable for the business event (e.g. `invoice.paid:<paymentId>`). */
  async emit(organizationId: string, event: string, data: Record<string, unknown>, eventId: string): Promise<number> {
    const endpoints = await this.prisma.webhookEndpoint.findMany({
      where: { organizationId, isActive: true, disabledAt: null, OR: [{ events: { has: '*' } }, { events: { has: event } }] },
      select: { id: true },
    });
    let created = 0;
    for (const ep of endpoints) {
      const payload = { id: eventId, type: event, createdAt: new Date().toISOString(), organizationId, data };
      try {
        const d = await this.prisma.webhookDelivery.create({ data: { organizationId, endpointId: ep.id, eventId, event, payload: payload as never } });
        await this.queues.add('webhooks', 'deliver', { deliveryId: d.id }, { attempts: 8, backoff: { type: 'exponential', delay: 10_000 } });
        created++;
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // duplicate eventId for this endpoint: already queued
      }
    }
    return created;
  }
}
