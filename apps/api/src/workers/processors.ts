import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../config/env.js';
import { DunningService, RecurringService } from '../invoicing/recurring.service.js';
import { PdfService } from '../invoicing/pdf.service.js';
import { MailService, type MailJob } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Job logic, independent of BullMQ plumbing so it can be called directly (tests,
 * one-off admin runs) or from a Worker. Every execution is recorded in JobLog.
 */
@Injectable()
export class WorkerProcessors {
  private readonly logger = new Logger('Workers');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly pdf: PdfService,
    private readonly recurring: RecurringService,
    private readonly dunning: DunningService,
  ) {}

  /** Wraps a job body with JobLog bookkeeping (start, duration, result or error). */
  async tracked<T>(queue: string, jobName: string, job: Pick<Job, 'id' | 'attemptsMade'> | undefined, organizationId: string | undefined, fn: () => Promise<T>): Promise<T> {
    const started = Date.now();
    const log = await this.prisma.jobLog.create({ data: { organizationId, queue, jobName, jobId: job?.id ? String(job.id) : undefined, status: 'ACTIVE', attempts: (job?.attemptsMade ?? 0) + 1, startedAt: new Date() } }).catch(() => null);
    try {
      const result = await fn();
      if (log) await this.prisma.jobLog.update({ where: { id: log.id }, data: { status: 'COMPLETED', result: (result ?? null) as never, finishedAt: new Date(), durationMs: Date.now() - started } });
      return result;
    } catch (e) {
      if (log) await this.prisma.jobLog.update({ where: { id: log.id }, data: { status: 'FAILED', error: (e as Error).message.slice(0, 500), finishedAt: new Date(), durationMs: Date.now() - started } }).catch(() => undefined);
      throw e;
    }
  }

  mailSend(job: Job<MailJob>) {
    return this.tracked('mail', 'send', job, undefined, () => this.mail.deliver(job.data, job.attemptsMade + 1));
  }

  /** Render an invoice PDF and store it as a FileAsset attached to the invoice. */
  async pdfInvoice(job: Job<{ organizationId: string; invoiceId: string }>) {
    const { organizationId, invoiceId } = job.data;
    return this.tracked('pdf', 'invoice', job, organizationId, async () => {
      const { buffer, filename: rawName } = await this.pdf.invoicePdf(organizationId, invoiceId);
      // The invoice number comes from an organization-configurable prefix ("../../x"): never let it pick the path.
      const filename = rawName.replace(/[^\w.\- ]/g, '_');
      const storageKey = join(organizationId, 'invoices', filename);
      const full = join(this.env.STORAGE_LOCAL_PATH, storageKey);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, buffer);
      const asset = await this.prisma.fileAsset.create({ data: { organizationId, storageKey, filename, mimeType: 'application/pdf', sizeBytes: BigInt(buffer.length), entityType: 'Invoice', entityId: invoiceId } });
      return { fileAssetId: asset.id, bytes: buffer.length };
    });
  }

  billing(job: Pick<Job, 'id' | 'name' | 'attemptsMade'>) {
    return this.tracked('billing', job.name, job, undefined, async () => {
      switch (job.name) {
        case 'recurring-invoices': return this.recurring.runDue(new Date());
        case 'overdue': return { marked: await this.dunning.markOverdue(new Date()) };
        case 'reminders': return this.dunning.sendReminders(new Date());
        default: throw new Error(`Unknown billing job ${job.name}`);
      }
    });
  }
}
