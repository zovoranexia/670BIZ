import { Controller, Get, Inject, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService, withTimeout } from '../queues/queue.service.js';

@ApiTags('Health')
@Controller('health')
@SkipThrottle()
export class HealthController {
  private readonly logger = new Logger('Health');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Liveness: the process is up. Used by the container healthcheck. */
  @Public()
  @Get()
  live() {
    return { status: 'ok', time: new Date().toISOString() };
  }

  /** Readiness: dependencies answer. Returns 503 when the database or Redis is down. */
  @Public()
  @Get('ready')
  async ready() {
    const checks: Record<string, { status: 'ok' | 'down'; latencyMs?: number; error?: string }> = {};
    const time = async (name: string, fn: () => Promise<unknown>) => {
      const t = Date.now();
      try {
        await fn();
        checks[name] = { status: 'ok', latencyMs: Date.now() - t };
      } catch (e) {
        // This route is public: log the cause server-side, never return connection strings / hostnames to the caller.
        this.logger.warn(`readiness check "${name}" failed: ${(e as Error).message.slice(0, 200)}`);
        checks[name] = { status: 'down', error: 'unavailable' };
      }
    };
    await time('database', () => this.prisma.$queryRaw`SELECT 1`);
    // ioredis queues commands forever while Redis is down: without the timeout this probe would hang instead of answering 503.
    if (!this.env.DISABLE_QUEUES) await time('redis', () => withTimeout(this.queues.getConnection().ping(), 2000));
    const ok = Object.values(checks).every((c) => c.status === 'ok');
    if (!ok) throw new ServiceUnavailableException({ statusCode: 503, code: 'NOT_READY', message: 'Dependency unavailable', details: checks });
    return { status: 'ok', checks };
  }
}
