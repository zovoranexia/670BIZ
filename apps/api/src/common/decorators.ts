import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiQuery, ApiSecurity } from '@nestjs/swagger';
import { z, type ZodType } from 'zod';
import type { AppModuleKey, PermissionKey } from '@670biz/shared';
import type { AppRequest, AuthContext } from './auth-context.js';

export const IS_PUBLIC = 'isPublic';
export const NO_TENANT = 'noTenant';
export const PERMISSIONS_KEY = 'permissions';
export const MODULE_KEY = 'requiredModule';
export const VALIDATE_KEY = 'validate';
export const AUDIT_KEY = 'audit';

/** No authentication (marketing site, pay links, webhooks, login). Always pair with a throttle. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated but not tied to an organization (e.g. /auth/me, switch-org). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Caller must hold ALL listed permissions in the active organization. */
export const RequirePermission = (...keys: PermissionKey[]) =>
  applyDecorators(SetMetadata(PERMISSIONS_KEY, keys), ApiBearerAuth(), ApiSecurity('api-key'));
/** Override the module inferred from the permission (rarely needed). */
export const RequireModule = (module: AppModuleKey) => SetMetadata(MODULE_KEY, module);

export interface ValidateSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}
/**
 * Declares Zod schemas for a handler. The ValidationInterceptor parses and
 * REPLACES req.body/query/params with the parsed (coerced, stripped) values, and
 * the same schemas are published to OpenAPI.
 */
export const Validate = (schemas: ValidateSchemas) => {
  const decorators: MethodDecorator[] = [SetMetadata(VALIDATE_KEY, schemas) as MethodDecorator];
  if (schemas.body) decorators.push(ApiBody({ schema: toOpenApi(schemas.body) }) as MethodDecorator);
  if (schemas.query) {
    const json = toOpenApi(schemas.query) as { properties?: Record<string, object>; required?: string[] };
    for (const [name, schema] of Object.entries(json.properties ?? {})) {
      decorators.push(ApiQuery({ name, required: json.required?.includes(name) ?? false, schema: schema as never }) as MethodDecorator);
    }
  }
  return applyDecorators(...decorators);
};

function toOpenApi(schema: ZodType): object {
  try {
    return z.toJSONSchema(schema, { target: 'openapi-3.0', unrepresentable: 'any', io: 'input' }) as object;
  } catch {
    return { type: 'object' };
  }
}

/** Write an ActivityLog row after the handler succeeds. */
export const Audit = (action: string, entityType?: string) => SetMetadata(AUDIT_KEY, { action, entityType });

/** The resolved AuthContext (identity + tenant + permissions). */
export const Ctx = createParamDecorator((_: unknown, host: ExecutionContext): AuthContext => {
  const req = host.switchToHttp().getRequest<AppRequest>();
  if (!req.ctx) throw new Error('Ctx() used on a route without a tenant context');
  return req.ctx;
});

export const Identity = createParamDecorator((_: unknown, host: ExecutionContext) => host.switchToHttp().getRequest<AppRequest>().identity);
