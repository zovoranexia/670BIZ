import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, notFound } from '../common/errors.js';
import { D, r4, type Dec } from '../common/money.js';
import { toDate } from '../common/pagination.js';
import type { TenantDb, TenantTx } from '../prisma/prisma.service.js';

export type Db = TenantDb | TenantTx;

/** Permission + module check usable inside services. */
export function can(ctx: AuthContext, key: PermissionKey): boolean {
  const mod = moduleOfPermission(key);
  return ctx.permissions.has(key) && (mod === 'CORE' || ctx.modules.has(mod));
}

/** 4-dp string for any Decimal-ish value (null stays null). */
export const fmt = (v: Prisma.Decimal.Value | null | undefined): string | null => (v === null || v === undefined ? null : D(v).toFixed(4));
export const dateOnly = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
export const dateIn = (s: string | null | undefined): Date | null | undefined => (s === undefined ? undefined : s === null ? null : toDate(s));
/** `undefined` stays undefined (untouched), `null` clears, anything else becomes a Decimal. */
export const decIn = (s: string | null | undefined): Dec | null | undefined => (s === undefined ? undefined : s === null ? null : D(s));

export const USER_BRIEF = { id: true, name: true, email: true, avatarUrl: true } as const;

/** Minutes -> hours as an exact 4-dp decimal. */
export const hoursOf = (minutes: number): Dec => r4(D(minutes).dividedBy(60));

/** The user must be an ACTIVE member of the organization. */
export async function assertMember(db: Db, userId: string, label = 'User') {
  const m = await db.membership.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } });
  if (!m) throw badRequest('USER_NOT_IN_ORGANIZATION', `${label} is not an active member of this organization`);
}

export async function assertMembers(db: Db, userIds: string[]) {
  const unique = [...new Set(userIds)];
  if (!unique.length) return;
  const found = await db.membership.findMany({ where: { userId: { in: unique }, status: 'ACTIVE' }, select: { userId: true } });
  if (found.length !== unique.length) throw badRequest('USER_NOT_IN_ORGANIZATION', 'One or more users are not active members of this organization');
}

export async function assertContact(db: Db, contactId: string) {
  const c = await db.contact.findFirst({ where: { id: contactId, deletedAt: null }, select: { id: true, name: true, currencyCode: true, paymentTermsDays: true } });
  if (!c) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
  return c;
}

export async function loadProject(db: Db, projectId: string) {
  const p = await db.project.findFirst({ where: { id: projectId } });
  if (!p) throw notFound('Project');
  return p;
}

/** Validates an optional project reference (tenant scoped) for create/update bodies. */
export async function assertProject(db: Db, projectId: string) {
  const p = await db.project.findFirst({ where: { id: projectId }, select: { id: true, isArchived: true, billingType: true, status: true } });
  if (!p) throw badRequest('PROJECT_NOT_FOUND', 'Project not found');
  return p;
}

export async function orgTimeZone(db: Db, orgId: string): Promise<string> {
  const o = await db.organization.findUnique({ where: { id: orgId }, select: { timezone: true } });
  return o?.timezone || 'Asia/Dili';
}

/** Transaction-scoped advisory lock (released at commit/rollback). Serialises critical sections per key. */
export async function advisoryLock(tx: TenantTx, key: string) {
  await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

export const sortDir = (s: string | undefined, fallback: Record<string, 'asc' | 'desc'>[]) => {
  if (!s) return fallback;
  const [k, d] = s.split(':') as [string, 'asc' | 'desc'];
  return [{ [k]: d }, { id: 'asc' as const }];
};

export const userName = (u: { name: string } | null | undefined) => u?.name ?? null;
