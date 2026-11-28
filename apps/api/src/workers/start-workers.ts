import type { INestApplicationContext } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { QueueService } from '../queues/queue.service.js';
import { WorkerProcessors } from './processors.js';
import { WebhookDeliveryProcessor } from '../webhooks/delivery.processor.js';

const log = new Logger('Workers');

/**
 * Starts the BullMQ consumers and registers the recurring schedules. Used by the
 * dedicated worker process (worker.ts) and, when EMBED_WORKERS=true, by the API.
 * Schedulers are idempotent (`upsertJobScheduler`), so any number of worker
 * replicas can start without duplicating schedules.
 */
export async function startWorkers(app: INestApplicationContext): Promise<{ close: () => Promise<void> }> {
  const queues = app.get(QueueService);
  const procs = app.get(WorkerProcessors);
  const webhooks = app.get(WebhookDeliveryProcessor);
  const connection = queues.getConnection();

  const workers: Worker[] = [
    new Worker('mail', (job: Job) => procs.mailSend(job), { connection, concurrency: 5 }),
    new Worker('pdf', (job: Job) => procs.pdfInvoice(job), { connection, concurrency: 2 }), // CPU heavy: keep low
    new Worker('billing', (job: Job) => procs.billing(job), { connection, concurrency: 1 }),
    new Worker('webhooks', (job: Job) => webhooks.deliver(job), { connection, concurrency: 10 }),
  ];
  for (const w of workers) {
    w.on('failed', (job, err) => log.warn(`${w.name}:${job?.name} failed (attempt ${job?.attemptsMade}): ${err.message}`));
    w.on('error', (err) => log.error(`${w.name} worker error: ${err.message}`));
  }

  const billing = queues.queue('billing');
  await billing.upsertJobScheduler('recurring-invoices', { pattern: '5 * * * *' }, { name: 'recurring-invoices' }); // hourly
  await billing.upsertJobScheduler('overdue', { pattern: '0 1 * * *', tz: 'UTC' }, { name: 'overdue' }); // 10:00 Asia/Dili
  await billing.upsertJobScheduler('reminders', { pattern: '0 2 * * *', tz: 'UTC' }, { name: 'reminders' }); // 11:00 Asia/Dili

  log.log(`workers started: ${workers.map((w) => w.name).join(', ')}`);
  return {
    close: async () => {
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}
