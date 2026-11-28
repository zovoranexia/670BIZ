import { HttpException } from '@nestjs/common';

/** Business-rule failure with a stable machine code the web app can translate. */
export class DomainError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super({ statusCode: status, code, message, details }, status);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new DomainError(400, code, message, details);
export const unauthorized = (code = 'UNAUTHORIZED', message = 'Authentication required') => new DomainError(401, code, message);
export const forbidden = (code = 'FORBIDDEN', message = 'You do not have access to this resource') => new DomainError(403, code, message);
export const notFound = (what = 'Resource') => new DomainError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) => new DomainError(409, code, message, details);
export const unprocessable = (code: string, message: string, details?: unknown) => new DomainError(422, code, message, details);
