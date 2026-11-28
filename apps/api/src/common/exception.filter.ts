import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { TenantViolationError } from '../prisma/tenant-extension.js';

/** One consistent error envelope: { statusCode, code, message, details? }. Internals never leak. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.map(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    res.status(status).json(body);
  }

  private map(e: unknown): { status: number; body: Record<string, unknown> } {
    if (e instanceof HttpException) {
      const r = e.getResponse();
      const status = e.getStatus();
      if (typeof r === 'object' && r && 'code' in r) return { status, body: r as Record<string, unknown> };
      const message = typeof r === 'string' ? r : ((r as { message?: string | string[] }).message ?? e.message);
      return { status, body: { statusCode: status, code: HTTP_CODE[status] ?? 'ERROR', message: Array.isArray(message) ? message.join('; ') : message } };
    }
    if (e instanceof ZodError) {
      return { status: 400, body: { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Request validation failed', details: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } };
    }
    if (e instanceof TenantViolationError) {
      return { status: 403, body: { statusCode: 403, code: 'TENANT_VIOLATION', message: 'Cross-tenant access rejected' } };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return { status: 409, body: { statusCode: 409, code: 'DUPLICATE', message: 'A record with these unique values already exists', details: { fields: (e.meta?.target as string[] | undefined) ?? [] } } };
      if (e.code === 'P2025') return { status: 404, body: { statusCode: 404, code: 'NOT_FOUND', message: 'Record not found' } };
      if (e.code === 'P2003') return { status: 409, body: { statusCode: 409, code: 'IN_USE', message: 'Record is referenced by other data' } };
    }
    // DB trigger guards (append-only ledger, balance, closed fiscal period) surface as raw errors.
    const msg = e instanceof Error ? e.message : '';
    // Numeric overflow (SQLSTATE 22003: more digits than Decimal(19,4) etc. allows) is a client error, however Prisma wraps it:
    // P2020, P2010 (raw query, meta.code 22003) or an unknown request error carrying the Postgres message.
    const known = e instanceof Prisma.PrismaClientKnownRequestError ? e : undefined;
    if (known?.code === 'P2020' || (known?.code === 'P2010' && (known.meta as { code?: string } | undefined)?.code === '22003') || /\b22003\b|numeric field overflow|Value out of range for the type/i.test(msg)) {
      return { status: 422, body: { statusCode: 422, code: 'VALUE_OUT_OF_RANGE', message: 'A number in the request is outside the allowed range' } };
    }
    if (known?.code === 'P2000') return { status: 422, body: { statusCode: 422, code: 'VALUE_TOO_LONG', message: 'A value in the request is too long' } };
    if (/Ledger is append-only|Unbalanced journal entry|Cannot post to a closed fiscal period|Cross-tenant journal line/.test(msg)) {
      return { status: 422, body: { statusCode: 422, code: 'LEDGER_INTEGRITY', message: msg.split('\n').pop()?.replace(/^.*?ERROR:\s*/, '') ?? 'Ledger integrity violation' } };
    }
    return { status: 500, body: { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' } };
  }
}

const HTTP_CODE: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 413: 'PAYLOAD_TOO_LARGE', 429: 'RATE_LIMITED',
};
