import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { AccessService } from '../common/access.service.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { assertRoleAssignable, missingFrom, ROLE_WITH_KEYS, roleKeys, type RoleWithKeys } from './access-rules.js';

const INVITE_TTL_MS = 7 * 86_400_000;

const MEMBER_INCLUDE = {
  user: { select: { id: true, email: true, name: true, status: true, lastLoginAt: true, avatarUrl: true } },
  role: { select: { id: true, key: true, name: true, isSystem: true } },
} as const;

type MemberRow = Prisma.MembershipGetPayload<{ include: typeof MEMBER_INCLUDE }>;
const view = (m: MemberRow) => ({ id: m.id, userId: m.userId, status: m.status, role: m.role, user: m.user, invitedAt: m.invitedAt, joinedAt: m.joinedAt, createdAt: m.createdAt });

@Injectable()
export class MembersService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly crypto: CryptoService,
    private readonly mail: MailService,
  ) {}

  // ------------------------------------------------------------------ helpers
  /** Global system roles + this organization's custom roles (the one deliberate cross-tenant read: system roles have organizationId = NULL). */
  async loadRole(ctx: AuthContext, roleId: string): Promise<RoleWithKeys> {
    const role = await this.prisma.role.findFirst({ where: { id: roleId, OR: [{ organizationId: null }, { organizationId: ctx.orgId }] }, include: ROLE_WITH_KEYS });
    if (!role) throw badRequest('INVALID_ROLE', 'Role not found');
    return role;
  }

  private async loadMember(ctx: AuthContext, id: string) {
    const m = await this.prisma.tenant(ctx.orgId).membership.findUnique({ where: { id }, include: { ...MEMBER_INCLUDE, role: { include: ROLE_WITH_KEYS } } });
    if (!m) throw notFound('Member');
    return m;
  }

  /**
   * SECURITY: you can only manage members whose current access is within your own (an ADMIN must not be
   * able to demote, suspend or remove an OWNER). Per-member grants/denies are taken into account.
   */
  private assertCanManage(ctx: AuthContext, m: { role: RoleWithKeys; permissionOverrides: unknown }) {
    const effective = new Set(roleKeys(m.role));
    const ov = m.permissionOverrides as { grant?: string[]; deny?: string[] } | null;
    ov?.grant?.forEach((p) => effective.add(p));
    ov?.deny?.forEach((p) => effective.delete(p));
    const excess = missingFrom(ctx, effective);
    if (excess.length) throw forbidden('TARGET_OUTRANKS_CALLER', 'You cannot manage a member who has permissions you do not have yourself');
  }

  /**
   * SECURITY: an organization must always keep at least one active OWNER. Runs inside the transaction that
   * holds the organization row lock, so two concurrent demotions cannot both pass.
   */
  private async assertNotLastOwner(tx: TenantTx, m: { id: string; status: string; role: { key: string } }) {
    if (m.role.key !== 'OWNER' || m.status !== 'ACTIVE') return;
    const others = await tx.membership.count({ where: { id: { not: m.id }, status: 'ACTIVE', role: { key: 'OWNER', organizationId: null }, user: { status: 'ACTIVE', deletedAt: null } } });
    if (others === 0) throw conflict('LAST_OWNER', 'An organization must keep at least one active owner');
  }

  private lock(tx: TenantTx, orgId: string) {
    return tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
  }

  // ------------------------------------------------------------------ list
  async list(ctx: AuthContext, q: PageQuery & { status?: string; roleId?: string }) {
    const where: Prisma.MembershipWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.roleId ? { roleId: q.roleId } : {}),
      ...(q.q ? { user: { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } } : {}),
    };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.membership.findMany({ where, include: MEMBER_INCLUDE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...skipTake(q) }),
      db.membership.count({ where }),
    ]);
    return paged(items.map(view), total, q);
  }

  // ------------------------------------------------------------------ invite
  async invite(ctx: AuthContext, b: { email: string; roleId: string; name?: string }) {
    const role = await this.loadRole(ctx, b.roleId);
    assertRoleAssignable(ctx, role);

    const existing = await this.prisma.user.findUnique({ where: { email: b.email } });
    if (existing && (existing.status === 'DISABLED' || existing.deletedAt)) throw conflict('USER_DISABLED', 'This account is disabled');

    const { member, token } = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const user = existing ?? (await tx.user.create({ data: { email: b.email, name: b.name ?? b.email.split('@')[0]!, status: 'INVITED' } }));
      const m = await tx.membership.findFirst({ where: { userId: user.id } });
      if (m) throw conflict(m.status === 'INVITED' ? 'ALREADY_INVITED' : 'ALREADY_MEMBER', m.status === 'INVITED' ? 'This person already has a pending invitation (use resend)' : 'This person is already a member');
      const created = await tx.membership.create({ data: { userId: user.id, roleId: role.id, status: 'INVITED', invitedById: ctx.userId, invitedAt: new Date() } as never, include: MEMBER_INCLUDE });
      return { member: created, token: await this.issueToken(tx, ctx.orgId, user.id, role.id) };
    });
    await this.sendInvite(ctx, member.user.email, member.user.name, token, member.id);
    return view(member);
  }

  async resend(ctx: AuthContext, id: string) {
    const m = await this.loadMember(ctx, id);
    if (m.status !== 'INVITED') throw conflict('NOT_INVITED', 'Only pending invitations can be resent');
    this.assertCanManage(ctx, m);
    assertRoleAssignable(ctx, m.role);
    const token = await this.prisma.tenant(ctx.orgId).$transaction((tx) => this.issueToken(tx, ctx.orgId, m.userId, m.roleId));
    await this.sendInvite(ctx, m.user.email, m.user.name, token, m.id);
    return view(m);
  }

  /** Invalidates earlier unused invitations for this user+org and returns a fresh raw token (only its hash is stored). */
  private async issueToken(tx: TenantTx, orgId: string, userId: string, roleId: string): Promise<string> {
    await tx.authToken.updateMany({ where: { userId, purpose: 'INVITE', usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const token = this.crypto.token(32);
    await tx.authToken.create({ data: { userId, purpose: 'INVITE', tokenHash: this.crypto.sha256(token), organizationId: orgId, roleId, expiresAt: new Date(Date.now() + INVITE_TTL_MS) } });
    return token;
  }

  private async sendInvite(ctx: AuthContext, to: string, name: string, token: string, membershipId: string) {
    const [org, inviter] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true, defaultLocale: true } }),
      ctx.userId ? this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }) : null,
    ]);
    const url = `${this.env.APP_URL}/accept-invite?token=${token}`;
    const inviterName = inviter?.name ?? 'An administrator';
    await this.mail.enqueue({
      organizationId: ctx.orgId,
      to,
      templateKey: 'auth.invite',
      locale: org?.defaultLocale,
      vars: { org: { name: org?.name }, inviter: { name: inviterName }, invite: { url }, user: { name } },
      subject: `You have been invited to ${org?.name ?? '670Biz'}`,
      text: `Hello,\n\n${inviterName} invited you to join ${org?.name ?? '670Biz'}. Accept: ${url}\n\nThis link is valid for 7 days.`,
      entityType: 'Membership',
      entityId: membershipId,
    });
  }

  // ------------------------------------------------------------------ role change / suspend / reactivate / remove
  async changeRole(ctx: AuthContext, id: string, roleId: string) {
    const first = await this.loadMember(ctx, id);
    // SECURITY: nobody changes their own role (no self-promotion, no accidental self-demotion).
    if (ctx.userId && first.userId === ctx.userId) throw forbidden('CANNOT_CHANGE_OWN_ROLE', 'You cannot change your own role');
    const role = await this.loadRole(ctx, roleId);
    assertRoleAssignable(ctx, role);
    this.assertCanManage(ctx, first);

    const updated = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      const m = await tx.membership.findUnique({ where: { id }, include: { role: { include: ROLE_WITH_KEYS } } });
      if (!m) throw notFound('Member');
      if (role.key !== 'OWNER') await this.assertNotLastOwner(tx, m);
      if (m.status === 'INVITED') await tx.authToken.updateMany({ where: { userId: m.userId, purpose: 'INVITE', usedAt: null }, data: { roleId: role.id } });
      return tx.membership.update({ where: { id }, data: { roleId: role.id }, include: MEMBER_INCLUDE });
    });
    this.access.invalidate(ctx.orgId);
    return view(updated);
  }

  async suspend(ctx: AuthContext, id: string) {
    const first = await this.loadMember(ctx, id);
    this.assertCanManage(ctx, first);
    const updated = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      const m = await tx.membership.findUnique({ where: { id }, include: { role: { include: ROLE_WITH_KEYS } } });
      if (!m) throw notFound('Member');
      if (m.status !== 'ACTIVE') throw conflict('NOT_ACTIVE', 'Only active members can be suspended');
      await this.assertNotLastOwner(tx, m);
      if (ctx.userId && m.userId === ctx.userId) throw badRequest('CANNOT_SUSPEND_SELF', 'You cannot suspend yourself');
      return tx.membership.update({ where: { id }, data: { status: 'SUSPENDED' }, include: MEMBER_INCLUDE });
    });
    this.access.invalidate(ctx.orgId);
    return view(updated);
  }

  async reactivate(ctx: AuthContext, id: string) {
    const m = await this.loadMember(ctx, id);
    if (m.status !== 'SUSPENDED') throw conflict('NOT_SUSPENDED', 'Only suspended members can be reactivated');
    this.assertCanManage(ctx, m);
    if (m.user.status !== 'ACTIVE') throw conflict('USER_DISABLED', 'This account is not active');
    const updated = await this.prisma.tenant(ctx.orgId).membership.update({ where: { id }, data: { status: 'ACTIVE' }, include: MEMBER_INCLUDE });
    this.access.invalidate(ctx.orgId);
    return view(updated);
  }

  async remove(ctx: AuthContext, id: string) {
    const first = await this.loadMember(ctx, id);
    this.assertCanManage(ctx, first);
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      const m = await tx.membership.findUnique({ where: { id }, include: { role: { include: ROLE_WITH_KEYS } } });
      if (!m) throw notFound('Member');
      await this.assertNotLastOwner(tx, m);
      // Pending invitations die with the membership, and so does the person's portal scope here.
      await tx.authToken.updateMany({ where: { userId: m.userId, purpose: 'INVITE', usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await tx.portalAccess.deleteMany({ where: { userId: m.userId } });
      await tx.membership.delete({ where: { id } });
    });
    this.access.invalidate(ctx.orgId);
  }
}
