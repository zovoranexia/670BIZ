import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export interface MembershipAccess {
  membershipId: string;
  roleKey: string;
  permissions: Set<string>;
}

interface Entry<T> {
  value: T;
  expires: number;
}

/**
 * Resolves "what may this member do in this organization" with a short TTL cache
 * (30s) so the guards do not hit the database on every request. Role/membership
 * changes call `invalidate()`; the TTL bounds staleness across API replicas.
 */
@Injectable()
export class AccessService {
  private static readonly TTL_MS = 30_000;
  private readonly members = new Map<string, Entry<MembershipAccess | null>>();
  private readonly orgs = new Map<string, Entry<{ status: string; isPlatformOwner: boolean; modules: Set<string> } | null>>();

  constructor(private readonly prisma: PrismaService) {}

  invalidate(orgId?: string) {
    if (!orgId) {
      this.members.clear();
      this.orgs.clear();
      return;
    }
    for (const k of this.members.keys()) if (k.endsWith(`:${orgId}`)) this.members.delete(k);
    this.orgs.delete(orgId);
  }

  async membership(userId: string, orgId: string): Promise<MembershipAccess | null> {
    const key = `${userId}:${orgId}`;
    const hit = this.members.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;

    const m = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId: orgId } },
      include: { role: { include: { permissions: { include: { permission: true } } } }, user: { select: { status: true, deletedAt: true } } },
    });
    let value: MembershipAccess | null = null;
    if (m && m.status === 'ACTIVE' && m.user.status === 'ACTIVE' && !m.user.deletedAt) {
      const perms = new Set(m.role.permissions.map((rp) => rp.permission.key));
      const overrides = m.permissionOverrides as { grant?: string[]; deny?: string[] } | null;
      overrides?.grant?.forEach((p) => perms.add(p));
      overrides?.deny?.forEach((p) => perms.delete(p));
      value = { membershipId: m.id, roleKey: m.role.key, permissions: perms };
    }
    this.members.set(key, { value, expires: Date.now() + AccessService.TTL_MS });
    return value;
  }

  async organization(orgId: string) {
    const hit = this.orgs.get(orgId);
    if (hit && hit.expires > Date.now()) return hit.value;
    const o = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { status: true, isPlatformOwner: true, deletedAt: true, organizationModules: { where: { enabled: true }, select: { module: true } } },
    });
    const value = o && !o.deletedAt ? { status: o.status, isPlatformOwner: o.isPlatformOwner, modules: new Set(o.organizationModules.map((m) => m.module as string)) } : null;
    this.orgs.set(orgId, { value, expires: Date.now() + AccessService.TTL_MS });
    return value;
  }
}
