import { Prisma } from '@prisma/client';

/**
 * Tenant isolation at the data layer.
 *
 * `prisma.tenant(orgId)` returns a client whose every query on a tenant-scoped
 * model (any model with an `organizationId` column) is forced to that
 * organization: reads/updates/deletes get `organizationId` ANDed into `where`,
 * creates get it stamped into `data` (a different value is rejected). Services
 * therefore cannot accidentally read or write another tenant's rows even if a
 * developer forgets the filter.
 *
 * Not covered by design: NESTED writes (e.g. `lines: { create: [...] }`) and raw
 * SQL. Those paths set `organizationId` explicitly and are covered by tests and
 * (for the ledger) DB triggers.
 */
const TENANT_MODELS: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'organizationId'))
    .map((m) => m.name),
);

const WHERE_OPS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
]);

const UNIQUE_WHERE_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'update', 'delete', 'upsert']);

export class TenantViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantViolationError';
  }
}

export function isTenantModel(model: string): boolean {
  return TENANT_MODELS.has(model);
}

export function tenantExtension(organizationId: string) {
  if (!organizationId) throw new TenantViolationError('tenant() requires an organizationId');

  const stamp = (data: unknown): unknown => {
    if (Array.isArray(data)) return data.map(stamp);
    if (data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      if (d.organizationId !== undefined && d.organizationId !== organizationId) {
        throw new TenantViolationError('Cross-tenant write rejected');
      }
      // Relation-style writes (`organization: { connect }`) would bypass the stamp.
      if ('organization' in d) throw new TenantViolationError('Set organizationId via tenant(), not the organization relation');
      return { ...d, organizationId };
    }
    return data;
  };

  return Prisma.defineExtension({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          const a = (args ?? {}) as Record<string, any>;

          if (WHERE_OPS.has(operation)) {
            a.where = UNIQUE_WHERE_OPS.has(operation)
              ? { ...(a.where ?? {}), organizationId }
              : { AND: [a.where ?? {}, { organizationId }] };
          }
          if (operation === 'create' || operation === 'createMany' || operation === 'createManyAndReturn') {
            a.data = stamp(a.data);
          }
          if (operation === 'upsert') a.create = stamp(a.create);
          return query(a);
        },
      },
    },
  });
}
