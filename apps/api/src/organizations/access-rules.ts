import { isPermissionKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, DomainError, forbidden } from '../common/errors.js';

/** Prisma include fragment that loads a role with its permission keys. */
export const ROLE_WITH_KEYS = { permissions: { select: { permission: { select: { key: true } } } } } as const;

export interface RoleWithKeys {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  organizationId: string | null;
  permissions: { permission: { key: string } }[];
}

export const roleKeys = (r: Pick<RoleWithKeys, 'permissions'>): string[] => r.permissions.map((p) => p.permission.key).sort();

/** Permission keys in `wanted` the caller does not hold. */
export const missingFrom = (ctx: AuthContext, wanted: Iterable<string>): string[] => [...wanted].filter((k) => !ctx.permissions.has(k));

/**
 * SECURITY: who may be given a role.
 *  1. SUPER_ADMIN (platform:*) is never assignable through the API.
 *  2. The caller may only hand out roles whose permissions are a subset of their own (no escalation).
 */
export function assertRoleAssignable(ctx: AuthContext, role: RoleWithKeys): void {
  const keys = roleKeys(role);
  if (role.key === 'SUPER_ADMIN' || keys.some((k) => k.startsWith('platform:'))) {
    throw forbidden('ROLE_NOT_ASSIGNABLE', 'The platform role cannot be assigned through the API');
  }
  const excess = missingFrom(ctx, keys);
  if (excess.length) throw new DomainError(403, 'PRIVILEGE_ESCALATION', 'You cannot assign a role with permissions you do not have yourself', { missing: excess.slice(0, 20), total: excess.length });
}

/** Validates a list of permission keys for a custom role / API key scope list. */
export function assertGrantableKeys(ctx: AuthContext, keys: string[], what: 'role' | 'scope'): string[] {
  const unique = [...new Set(keys)];
  const unknown = unique.filter((k) => !isPermissionKey(k));
  if (unknown.length) throw badRequest(what === 'role' ? 'UNKNOWN_PERMISSION' : 'INVALID_SCOPE', `Unknown permission key(s): ${unknown.slice(0, 5).join(', ')}`);
  if (unique.some((k) => k.startsWith('platform:'))) throw forbidden('ROLE_NOT_ASSIGNABLE', 'Platform permissions cannot be granted through the API');
  const excess = missingFrom(ctx, unique);
  if (excess.length) throw new DomainError(403, 'PRIVILEGE_ESCALATION', 'You cannot grant permissions you do not have yourself', { missing: excess.slice(0, 20), total: excess.length });
  return unique.sort();
}
