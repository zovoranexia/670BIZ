import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ENV, type Env } from '../config/env.js';
import type { MailJob } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';

export interface OutboundEmail {
  organizationId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  templateKey: string;
  entityType: string;
  entityId: string;
}

/**
 * Outbound channel adapter for marketing messages. E-mail goes through the platform mail queue
 * (EmailLog row + BullMQ `mail` job consumed by the existing worker, which carries the HTML part).
 * There is no SMS provider adapter in this installation, so SMS is reported as unavailable and
 * callers must refuse to send rather than pretend.
 */
@Injectable()
export class MessageDeliveryService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  smsAvailable(): boolean {
    return false;
  }

  /** True when jobs are really enqueued (false in DISABLE_QUEUES mode, where delivery is intentionally a no-op). */
  get queueEnabled(): boolean {
    return !this.env.DISABLE_QUEUES;
  }

  /** Creates the EmailLog row; the caller queues the job after its own transaction commits. */
  async createLog(input: OutboundEmail, client: Pick<Prisma.TransactionClient, 'emailLog'> = this.prisma) {
    return client.emailLog.create({
      data: {
        organizationId: input.organizationId,
        toEmail: input.to,
        fromEmail: this.env.MAIL_FROM_ADDRESS,
        subject: input.subject,
        templateKey: input.templateKey,
        entityType: input.entityType,
        entityId: input.entityId,
      },
    });
  }

  /** Queues the send. `jobId` makes the BullMQ job itself idempotent. Returns false when Redis refused the job. */
  async queue(emailLogId: string, input: OutboundEmail, jobId?: string): Promise<boolean> {
    if (!this.queueEnabled) return true;
    const job: MailJob = { emailLogId, to: input.to, subject: input.subject, text: input.text, html: input.html };
    const added = await this.queues.add('mail', 'send', job, jobId ? { jobId } : undefined);
    return added !== null;
  }

  async enqueueEmail(input: OutboundEmail) {
    const log = await this.createLog(input);
    const queued = await this.queue(log.id, input);
    if (!queued) await this.prisma.emailLog.update({ where: { id: log.id }, data: { status: 'FAILED', error: 'Could not queue the message' } });
    return { emailLogId: log.id, queued };
  }
}
