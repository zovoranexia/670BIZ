import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AppRequest } from './auth-context.js';
import { AUDIT_KEY } from './decorators.js';

/** Writes an ActivityLog row after a handler decorated with @Audit() succeeds. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Audit');
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.get<{ action: string; entityType?: string } | undefined>(AUDIT_KEY, context.getHandler());
    if (!meta) return next.handle();
    const req = context.switchToHttp().getRequest<AppRequest>();
    return next.handle().pipe(
      tap((result) => {
        const ctx = req.ctx;
        if (!ctx) return;
        const entityId = (result && typeof result === 'object' && 'id' in result ? String((result as { id: unknown }).id) : undefined) ?? (req.params as Record<string, string>)?.id;
        void this.prisma.activityLog
          .create({
            data: {
              organizationId: ctx.orgId,
              userId: ctx.userId,
              apiKeyId: ctx.apiKeyId,
              action: meta.action,
              entityType: meta.entityType,
              entityId,
              ipAddress: ctx.ip,
              userAgent: ctx.userAgent,
            },
          })
          .catch((e: Error) => this.logger.warn(`audit write failed: ${e.message}`));
      }),
    );
  }
}
