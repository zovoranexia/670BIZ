import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { ENV, type Env } from '../config/env.js';

export const QUEUES = ['mail', 'pdf', 'billing', 'webhooks', 'provisioning'] as const;
export type QueueName = (typeof QUEUES)[number];

/**
 * Rejects when `p` has not settled after `ms`. The shared Redis connection uses `maxRetriesPerRequest: null`
 * (required by BullMQ), so while Redis is down ioredis queues commands and never rejects them: callers on a
 * request path must bound the wait themselves.
 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Producer side of BullMQ. The API only enqueues; the worker process (or the
 * embedded workers when EMBED_WORKERS=true) consumes. With DISABLE_QUEUES the
 * calls are no-ops, which keeps unit-ish tests free of Redis.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger('Queues');
  private connection?: Redis;
  private readonly queues = new Map<QueueName, Queue>();

  constructor(@Inject(ENV) private readonly env: Env) {}

  getConnection(): Redis {
    this.connection ??= new Redis(this.env.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true });
    return this.connection;
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, {
        connection: this.getConnection(),
        defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 7 * 86_400 } },
      });
      this.queues.set(name, q);
    }
    return q;
  }

  async add<T extends object>(name: QueueName, jobName: string, data: T, opts?: JobsOptions) {
    if (this.env.DISABLE_QUEUES) return null;
    try {
      return await this.queue(name).add(jobName, data, opts);
    } catch (e) {
      // A Redis outage must not fail the business transaction that already committed.
      this.logger.error(`enqueue ${name}:${jobName} failed: ${(e as Error).message}`);
      return null;
    }
  }

  async onModuleDestroy() {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    await this.connection?.quit().catch(() => undefined);
  }
}
