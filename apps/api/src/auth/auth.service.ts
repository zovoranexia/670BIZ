import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessService } from '../common/access.service.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, forbidden, unauthorized } from '../common/errors.js';
import { MailService } from '../mail/mail.service.js';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const DAY = 86_400_000;
const COMMON_PASSWORDS = new Set(['password123', '1234567890', 'qwertyuiop1', 'password1234', 'letmein1234', 'admin12345']);

export interface TokenPair {
  /** Internal: id of the stored refresh row (not exposed over HTTP). */
  refreshId?: string;
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  organizationId: string | null;
}
export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  /** Compared when the email is unknown so response time does not reveal which emails exist. */
  private readonly dummyHash: string;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
    private readonly access: AccessService,
    private readonly mail: MailService,
  ) {
    this.dummyHash = bcrypt.hashSync(`dummy-${Math.random()}`, env.PASSWORD_HASH_ROUNDS);
  }

  // ------------------------------------------------------------------ login

  async login(email: string, password: string, organizationSlug: string | undefined, client: ClientInfo) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    const now = new Date();

    if (user?.lockedUntil && user.lockedUntil > now) {
      await bcrypt.compare(password, this.dummyHash);
      throw unauthorized('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.');
    }
    const ok = await bcrypt.compare(password, user?.passwordHash ?? this.dummyHash);
    if (!user || !user.passwordHash || !ok || user.status !== 'ACTIVE' || user.deletedAt) {
      if (user && user.status === 'ACTIVE') {
        // Atomic increment: read-modify-write would let parallel guesses all store "count + 1" and bypass the lockout.
        const { failedLoginCount } = await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: { increment: 1 } }, select: { failedLoginCount: true } });
        if (failedLoginCount >= MAX_FAILED_LOGINS) {
          await this.prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000) } });
        }
      }
      throw unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');
    }

    const orgId = await this.pickOrganization(user.id, organizationSlug);
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now } });
    const tokens = await this.issue(user.id, orgId, client);
    return { ...tokens, user: await this.profile(user.id, orgId) };
  }

  private async pickOrganization(userId: string, slug?: string): Promise<string | null> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId, status: 'ACTIVE', organization: { status: 'ACTIVE', deletedAt: null } },
      include: { organization: { select: { id: true, slug: true } }, role: { select: { key: true } } },
      orderBy: { createdAt: 'asc' },
    });
    if (slug) {
      const m = memberships.find((x) => x.organization.slug === slug);
      if (!m) throw forbidden('NOT_A_MEMBER', 'You are not a member of that organization');
      return m.organizationId;
    }
    // Prefer staff memberships over CLIENT portal memberships.
    return (memberships.find((m) => m.role.key !== 'CLIENT') ?? memberships[0])?.organizationId ?? null;
  }

  // ------------------------------------------------------------------ tokens

  private async issue(userId: string, orgId: string | null, client: ClientInfo, familyId?: string): Promise<TokenPair> {
    const accessToken = await this.jwt.signAsync({ sub: userId, org: orgId, typ: 'access' });
    const refreshToken = this.crypto.token(48);
    const created = await this.prisma.refreshToken.create({
      data: {
        userId,
        organizationId: orgId,
        familyId: familyId ?? this.crypto.token(16),
        tokenHash: this.crypto.sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.env.JWT_REFRESH_TTL_DAYS * DAY),
        ipAddress: client.ip,
        userAgent: client.userAgent?.slice(0, 300),
      },
    });
    const decoded = this.jwt.decode<{ exp: number; iat: number }>(accessToken);
    return { accessToken, refreshToken, refreshId: created.id, expiresIn: decoded.exp - decoded.iat, organizationId: orgId };
  }

  /**
   * Refresh-token rotation with reuse detection. Each refresh token is single-use.
   * Presenting one that was already rotated means it was stolen (or replayed), so
   * the entire family is revoked and the user must log in again.
   */
  async refresh(raw: string, client: ClientInfo) {
    const hash = this.crypto.sha256(raw);
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hash } });
    if (!row) throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token is invalid');

    if (row.revokedAt || row.expiresAt < new Date()) {
      if (row.revokedAt) await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw unauthorized('REFRESH_TOKEN_REUSED', 'Refresh token is no longer valid. Please sign in again.');
    }
    // Atomic claim: only one concurrent request can flip revokedAt from NULL.
    const claimed = await this.prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (claimed.count !== 1) {
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw unauthorized('REFRESH_TOKEN_REUSED', 'Refresh token is no longer valid. Please sign in again.');
    }
    const user = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { status: true, deletedAt: true } });
    if (!user || user.status !== 'ACTIVE' || user.deletedAt) throw unauthorized('ACCOUNT_DISABLED', 'Account is disabled');

    // Keep the org only while membership is still active.
    let orgId = row.organizationId;
    if (orgId && !(await this.access.membership(row.userId, orgId))) orgId = await this.pickOrganization(row.userId);
    const next = await this.issue(row.userId, orgId, client, row.familyId);
    await this.prisma.refreshToken.update({ where: { id: row.id }, data: { replacedById: next.refreshId } });
    return next;
  }

  async logout(raw: string | undefined) {
    if (!raw) return;
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.crypto.sha256(raw) } });
    if (row) await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async logoutAll(userId: string) {
    await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async switchOrganization(userId: string, organizationId: string, client: ClientInfo) {
    const m = await this.access.membership(userId, organizationId);
    if (!m) throw forbidden('NOT_A_MEMBER', 'You are not a member of that organization');
    const tokens = await this.issue(userId, organizationId, client);
    return { ...tokens, user: await this.profile(userId, organizationId) };
  }

  // ------------------------------------------------------------------ profile

  async profile(userId: string, orgId: string | null) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true, email: true, name: true, locale: true, timezone: true, avatarUrl: true, twoFactorEnabled: true,
        memberships: { where: { status: 'ACTIVE' }, select: { organizationId: true, organization: { select: { id: true, name: true, slug: true, logoUrl: true, isPlatformOwner: true } }, role: { select: { key: true, name: true } } } },
      },
    });
    let permissions: string[] = [];
    let modules: string[] = [];
    let roleKey: string | null = null;
    if (orgId) {
      const m = await this.access.membership(userId, orgId);
      permissions = m ? [...m.permissions].sort() : [];
      roleKey = m?.roleKey ?? null;
      modules = [...((await this.access.organization(orgId))?.modules ?? [])].sort();
    }
    return {
      id: user.id, email: user.email, name: user.name, locale: user.locale, timezone: user.timezone, avatarUrl: user.avatarUrl, twoFactorEnabled: user.twoFactorEnabled,
      organizationId: orgId,
      role: roleKey,
      permissions,
      modules,
      organizations: user.memberships.map((m) => ({ ...m.organization, role: m.role.key })),
    };
  }

  // ------------------------------------------------------------------ registration (Client Hub)

  /** Self-service account for the Client Hub: a User + a customer Contact in the platform org + CLIENT membership. */
  async register(input: { name: string; company?: string; email: string; password: string; locale: string }, client: ClientInfo) {
    this.assertPasswordAllowed(input.password);
    const platform = await this.prisma.organization.findFirst({ where: { isPlatformOwner: true }, select: { id: true } });
    if (!platform) throw badRequest('PLATFORM_NOT_CONFIGURED', 'Registration is not available');
    const clientRole = await this.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'CLIENT' } });
    if (await this.prisma.user.findUnique({ where: { email: input.email } })) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');

    const hash = await bcrypt.hash(input.password, this.env.PASSWORD_HASH_ROUNDS);
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({ data: { email: input.email, name: input.name, passwordHash: hash, locale: input.locale } });
      const contact = await tx.contact.create({ data: { organizationId: platform.id, name: input.company || input.name, type: input.company ? 'COMPANY' : 'PERSON', isCustomer: true, email: input.email, preferredLocale: input.locale } });
      await tx.membership.create({ data: { userId: u.id, organizationId: platform.id, roleId: clientRole.id, joinedAt: new Date() } });
      await tx.portalAccess.create({ data: { organizationId: platform.id, contactId: contact.id, userId: u.id } });
      return u;
    });
    const tokens = await this.issue(user.id, platform.id, client);
    return { ...tokens, user: await this.profile(user.id, platform.id) };
  }

  // ------------------------------------------------------------------ password reset

  async requestPasswordReset(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== 'ACTIVE' || user.deletedAt) return; // identical response either way
    const token = this.crypto.token(32);
    await this.prisma.authToken.create({ data: { userId: user.id, purpose: 'PASSWORD_RESET', tokenHash: this.crypto.sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    const orgId = await this.pickOrganization(user.id);
    // SECURITY: deliberately NOT rendered from a MessageTemplate. Templates are editable by every organization the
    // user belongs to, and this message carries a credential-resetting token: a tenant admin must not be able to
    // rewrite it (e.g. to route the link through their own domain). `organizationId` only attributes the log row.
    await this.mail.enqueue({
      organizationId: orgId ?? undefined,
      to: user.email,
      locale: user.locale,
      subject: 'Reset your password',
      text: `Reset your password using this link (valid 1 hour): ${this.env.APP_URL}/reset-password?token=${token}`,
      entityType: 'User',
      entityId: user.id,
    });
  }

  async resetPassword(token: string, password: string) {
    this.assertPasswordAllowed(password);
    const row = await this.prisma.authToken.findUnique({ where: { tokenHash: this.crypto.sha256(token) } });
    if (!row || row.purpose !== 'PASSWORD_RESET' || row.usedAt || row.expiresAt < new Date()) throw badRequest('INVALID_TOKEN', 'This link is invalid or has expired');
    const hash = await bcrypt.hash(password, this.env.PASSWORD_HASH_ROUNDS);
    const claimed = await this.prisma.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw badRequest('INVALID_TOKEN', 'This link is invalid or has expired');
    await this.prisma.user.update({ where: { id: row.userId }, data: { passwordHash: hash, failedLoginCount: 0, lockedUntil: null } });
    await this.logoutAll(row.userId); // a password reset signs out every device
  }

  async changePassword(userId: string, current: string, next: string) {
    this.assertPasswordAllowed(next);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.passwordHash || !(await bcrypt.compare(current, user.passwordHash))) throw unauthorized('INVALID_CREDENTIALS', 'Current password is incorrect');
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(next, this.env.PASSWORD_HASH_ROUNDS) } });
    await this.logoutAll(userId);
  }

  // ------------------------------------------------------------------ invitations

  async acceptInvite(token: string, name: string, password: string, client: ClientInfo) {
    this.assertPasswordAllowed(password);
    const row = await this.prisma.authToken.findUnique({ where: { tokenHash: this.crypto.sha256(token) } });
    if (!row || row.purpose !== 'INVITE' || row.usedAt || row.expiresAt < new Date() || !row.organizationId) throw badRequest('INVALID_TOKEN', 'This invitation is invalid or has expired');
    const claimed = await this.prisma.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw badRequest('INVALID_TOKEN', 'This invitation is invalid or has expired');
    const existing = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { passwordHash: true, status: true } });
    const isNewAccount = !existing.passwordHash;
    if (isNewAccount) {
      // First-time account created by the invitation: the invitee chooses name and password.
      const hash = await bcrypt.hash(password, this.env.PASSWORD_HASH_ROUNDS);
      await this.prisma.user.update({ where: { id: row.userId }, data: { name, passwordHash: hash, status: 'ACTIVE', emailVerifiedAt: new Date() } });
    }
    // An EXISTING account keeps its credentials untouched (an invitation must never be a way to reset a password).
    await this.prisma.membership.updateMany({ where: { userId: row.userId, organizationId: row.organizationId }, data: { status: 'ACTIVE', joinedAt: new Date() } });
    this.access.invalidate(row.organizationId);
    if (!isNewAccount) return { accepted: true as const, requiresLogin: true as const, organizationId: row.organizationId };
    const tokens = await this.issue(row.userId, row.organizationId, client);
    return { ...tokens, user: await this.profile(row.userId, row.organizationId) };
  }

  private assertPasswordAllowed(password: string) {
    if (COMMON_PASSWORDS.has(password.toLowerCase())) throw badRequest('WEAK_PASSWORD', 'That password is too common');
  }
}
