import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { CryptoService } from '../common/crypto.service.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertSafeWebhookUrl } from './url-guard.js';

const MAX_ATTEMPTS = 8;
const AUTO_DISABLE_AFTER = 10;

/**
 * Delivers one outgoing webhook. Signing: `X-670Biz-Signature: t=<unix>,v1=<hex>`
 * where v1 = HMAC-SHA256(secret, `${t}.${body}`); receivers should reject old
 * timestamps and de-duplicate on `X-670Biz-Event-Id` (stable across retries).
 *
 * Retries use BullMQ's exponential backoff (see WebhookDispatcher.emit). After
 * MAX_ATTEMPTS the delivery is EXHAUSTED; after AUTO_DISABLE_AFTER consecutive
 * failed deliveries the endpoint is disabled so a dead receiver stops consuming
 * worker capacity.
 */
@Injectable()
export class WebhookDeliveryProcessor {
  private readonly logger = new Logger('WebhookDelivery');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async deliver(job: Pick<Job<{ deliveryId: string }>, 'data' | 'attemptsMade'>): Promise<void> {
    const delivery = await this.prisma.webhookDelivery.findUnique({ where: { id: job.data.deliveryId }, include: { endpoint: true } });
    if (!delivery || delivery.status === 'SUCCESS') return;
    const ep = delivery.endpoint;
    if (!ep.isActive || ep.disabledAt) {
      await this.prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: 'EXHAUSTED', responseBody: 'endpoint disabled' } });
      return;
    }

    const attempt = job.attemptsMade + 1;
    const body = JSON.stringify(delivery.payload);
    const t = Math.floor(Date.now() / 1000);
    const secret = this.crypto.decrypt(ep.secretCiphertext);
    const signature = `t=${t},v1=${this.crypto.hmac(secret, `${t}.${body}`)}`;

    let status = 0;
    let responseBody = '';
    try {
      // Re-validate at send time: DNS may have changed since the endpoint was saved (rebinding).
      await assertSafeWebhookUrl(ep.url, this.env.ALLOW_PRIVATE_WEBHOOK_TARGETS, { requireHttps: this.env.NODE_ENV === 'production' });
      const res = await fetch(ep.url, {
        method: 'POST',
        redirect: 'manual', // never follow redirects into internal addresses
        headers: { 'Content-Type': 'application/json', 'User-Agent': '670Biz-Webhooks/1.0', 'X-670Biz-Event': delivery.event, 'X-670Biz-Event-Id': delivery.eventId, 'X-670Biz-Delivery': delivery.id, 'X-670Biz-Signature': signature },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      responseBody = (await res.text()).slice(0, 500);
    } catch (e) {
      responseBody = (e as Error).message.slice(0, 500);
    }

    if (status >= 200 && status < 300) {
      await this.prisma.$transaction([
        this.prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: 'SUCCESS', attempts: attempt, responseStatus: status, responseBody, deliveredAt: new Date(), nextAttemptAt: null } }),
        this.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { failureCount: 0 } }),
      ]);
      return;
    }

    const exhausted = attempt >= MAX_ATTEMPTS;
    await this.prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: exhausted ? 'EXHAUSTED' : 'FAILED', attempts: attempt, responseStatus: status || null, responseBody, nextAttemptAt: exhausted ? null : new Date(Date.now() + 10_000 * 2 ** (attempt - 1)) } });
    if (exhausted) {
      const updated = await this.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { failureCount: { increment: 1 } } });
      if (updated.failureCount >= AUTO_DISABLE_AFTER) {
        await this.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { isActive: false, disabledAt: new Date() } });
        this.logger.warn(`webhook endpoint ${ep.id} auto-disabled after ${updated.failureCount} failed deliveries`);
      }
      return; // do not throw: BullMQ must not retry an exhausted delivery
    }
    throw new Error(`webhook delivery failed (${status || 'network error'}): ${responseBody.slice(0, 120)}`);
  }
}
