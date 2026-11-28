import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { AccessService } from '../common/access.service.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertGrantableKeys, assertRoleAssignable, missingFrom, ROLE_WITH_KEYS, roleKeys, type RoleWithKeys } from './access-rules.js';

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  private view(r: RoleWithKeys & { description: string | null; createdAt?: Date; updatedAt?: Date }, ctx: AuthContext, memberCount?: number) {
    let assignable = true;
    try {
      assertRoleAssignable(ctx, r);
    } catch {
      assignable = false;
    }
    return { id: r.id, key: r.key, name: r.name, description: r.description, isSystem: r.isSystem, organizationId: r.organizationId, permissions: roleKeys(r), memberCount, assignable, createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  /** Global system roles (organizationId NULL: the one deliberate cross-tenant read) + this organization's custom roles. */
  private async find(ctx: AuthContext, id: string) {
    const role = await this.prisma.role.findFirst({ where: { id, OR: [{ organizationId: null }, { organizationId: ctx.orgId }] }, include: ROLE_WITH_KEYS });
    if (!role) throw notFound('Role');
    return role;
  }

  async list(ctx: AuthContext) {
    const [roles, counts] = await Promise.all([
      this.prisma.role.findMany({
        // The platform role is only meaningful (and only listed) for the platform owner organization.
        where: { OR: [{ organizationId: null, ...(ctx.isPlatformOrg ? {} : { key: { not: 'SUPER_ADMIN' } }) }, { organizationId: ctx.orgId }] },
        include: ROLE_WITH_KEYS,
        orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      }),
      this.prisma.tenant(ctx.orgId).membership.groupBy({ by: ['roleId'], _count: { _all: true } }),
    ]);
    const countOf = new Map(counts.map((c) => [c.roleId, c._count._all]));
    return roles.map((r) => this.view(r, ctx, countOf.get(r.id) ?? 0));
  }

  async get(ctx: AuthContext, id: string) {
    const r = await this.find(ctx, id);
    return this.view(r, ctx, await this.prisma.tenant(ctx.orgId).membership.count({ where: { roleId: id } }));
  }

  private async permissionIds(keys: string[]) {
    const rows = await this.prisma.permission.findMany({ where: { key: { in: keys } }, select: { id: true, key: true } });
    if (rows.length !== keys.length) throw unprocessable('PERMISSION_NOT_SEEDED', 'Some permissions are not present in the database; run the seed');
    return rows.map((r) => r.id);
  }

  async create(ctx: AuthContext, b: { name: string; description?: string | null; permissions: string[] }) {
    const keys = assertGrantableKeys(ctx, b.permissions, 'role');
    const ids = await this.permissionIds(keys);
    const db = this.prisma.tenant(ctx.orgId);
    if (await db.role.findFirst({ where: { name: b.name } })) throw conflict('ROLE_EXISTS', 'A role with this name already exists');
    if (await this.prisma.role.findFirst({ where: { organizationId: null, name: { equals: b.name, mode: 'insensitive' } } })) throw conflict('ROLE_EXISTS', 'This name is reserved by a system role');
    const role = await db.role.create({
      data: { key: 'CUSTOM', name: b.name, description: b.description ?? null, isSystem: false, permissions: { create: ids.map((permissionId) => ({ permissionId })) } } as never,
    });
    this.access.invalidate(ctx.orgId);
    return this.get(ctx, role.id);
  }

  async update(ctx: AuthContext, id: string, b: { name?: string; description?: string | null; permissions?: string[] }) {
    const role = await this.find(ctx, id);
    if (role.isSystem || role.organizationId === null) throw conflict('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be modified');
    // Editing a role is a form of granting it: you must already hold everything it contains today (else you could strip or reshape a more powerful role).
    const excess = missingFrom(ctx, roleKeys(role));
    if (excess.length) throw forbidden('PRIVILEGE_ESCALATION', 'You cannot modify a role that has permissions you do not have yourself');
    const keys = b.permissions ? assertGrantableKeys(ctx, b.permissions, 'role') : undefined;
    const ids = keys ? await this.permissionIds(keys) : undefined;
    const db = this.prisma.tenant(ctx.orgId);
    if (b.name && b.name !== role.name) {
      if (await db.role.findFirst({ where: { name: b.name, id: { not: id } } })) throw conflict('ROLE_EXISTS', 'A role with this name already exists');
      if (await this.prisma.role.findFirst({ where: { organizationId: null, name: { equals: b.name, mode: 'insensitive' } } })) throw conflict('ROLE_EXISTS', 'This name is reserved by a system role');
    }
    await db.$transaction(async (tx) => {
      await tx.role.update({ where: { id }, data: { ...(b.name ? { name: b.name } : {}), ...(b.description !== undefined ? { description: b.description } : {}) } });
      if (ids) {
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await tx.rolePermission.createMany({ data: ids.map((permissionId) => ({ roleId: id, permissionId })) });
      }
    });
    this.access.invalidate(ctx.orgId);
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const role = await this.find(ctx, id);
    if (role.isSystem || role.organizationId === null) throw conflict('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be deleted');
    const db = this.prisma.tenant(ctx.orgId);
    if (await db.membership.count({ where: { roleId: id } })) throw conflict('ROLE_IN_USE', 'Reassign the members of this role before deleting it');
    await db.role.delete({ where: { id } });
    this.access.invalidate(ctx.orgId);
  }
}
