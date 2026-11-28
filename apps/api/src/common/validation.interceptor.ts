import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { ZodError } from 'zod';
import type { AppRequest } from './auth-context.js';
import { VALIDATE_KEY, type ValidateSchemas } from './decorators.js';
import { DomainError } from './errors.js';

@Injectable()
export class ValidationInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const schemas = this.reflector.get<ValidateSchemas | undefined>(VALIDATE_KEY, context.getHandler());
    if (!schemas) return next.handle();
    const req = context.switchToHttp().getRequest<AppRequest>();
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params) as typeof req.params;
      if (schemas.query) {
        // Express 5 exposes req.query as a getter; define an own property with the parsed value.
        Object.defineProperty(req, 'query', { value: schemas.query.parse(req.query), writable: true, configurable: true, enumerable: true });
      }
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
    } catch (e) {
      if (e instanceof ZodError) {
        throw new DomainError(400, 'VALIDATION_ERROR', 'Request validation failed', e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      }
      throw e;
    }
    return next.handle();
  }
}
