import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { DEMO_VIEWER_ROLE, moduleOfPermission, type AppModuleKey, type PermissionKey } from '@670biz/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessService } from './access.service.js';
import { clientIp, type AppRequest, type AuthContext } from './auth-context.js';
import { CryptoService } from './crypto.service.js';
import { IS_PUBLIC, MODULE_KEY, NO_TENANT, PERMISSIONS_KEY } from './decorators.js';
import { DomainError, forbidden, unauthorized } from './errors.js';
import { QueueService, withTimeout } from '../queues/queue.service.js';
import type { Response } from 'express';

const REDIS_TIMEOUT_MS = 400;
const REDIS_RETRY_AFTER_MS = 5_000;

/**
 * Guard 1 of 3 (global): WHO is calling.
 * Accepts `Authorization: Bearer <access JWT>` or `x-api-key: <key>`.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly queues: QueueService,
  ) {}

  /** Fallback counters when Redis is unavailable (single-process, resets each minute). */
  private readonly localWindows = new Map<string, { window: number; count: number }>();
  private redisDownUntil = 0;

  /**
   * Per-key requests-per-minute limit (fixed one-minute window, counted in Redis so it holds across
   * API replicas). Keys without `rateLimitPerMin` are only subject to the global per-IP throttle.
   * If Redis is down the limit is enforced in memory instead: failing open would let a key bypass
   * its limit whenever Redis hiccups; failing closed would turn a cache outage into an API outage.
   */
  private async enforceKeyRateLimit(keyId: string, limit: number | null | undefined, res: Response): Promise<void> {
    if (!limit) return;
    const window = Math.floor(Date.now() / 60_000);
    let count: number;
    try {
      // While Redis is unreachable ioredis never rejects (commands queue up), so bound the wait and, after a
      // failure, skip Redis for a few seconds instead of delaying every request by the timeout.
      if (Date.now() < this.redisDownUntil) throw new Error('redis marked down');
      const redis = this.queues.getConnection();
      const key = `rl:apikey:${keyId}:${window}`;
      count = await withTimeout(redis.incr(key), REDIS_TIMEOUT_MS);
      if (count === 1) await withTimeout(redis.expire(key, 90), REDIS_TIMEOUT_MS);
    } catch {
      if (Date.now() >= this.redisDownUntil) this.redisDownUntil = Date.now() + REDIS_RETRY_AFTER_MS;
      const w = this.localWindows.get(keyId);
      count = w && w.window === window ? w.count + 1 : 1;
      this.localWindows.set(keyId, { window, count });
    }
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - count)));
    if (count > limit) {
      const retryAfter = 60 - Math.floor((Date.now() % 60_000) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      throw new DomainError(429, 'RATE_LIMITED', `API key rate limit of ${limit} requests per minute exceeded`);
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AppRequest>();

    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey === 'string' && apiKey) {
      const row = await this.prisma.apiKey.findUnique({ where: { keyHash: this.crypto.sha256(apiKey) } });
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) throw unauthorized('INVALID_API_KEY', 'Invalid or revoked API key');
      await this.enforceKeyRateLimit(row.id, row.rateLimitPerMin, context.switchToHttp().getResponse<Response>());
      // Fire-and-forget usage stamp; never block the request on it.
      void this.prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
      req.identity = { apiKeyId: row.id, orgId: row.organizationId, scopes: row.scopes };
      return true;
    }

    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; org: string | null; typ?: string }>(header.slice(7));
      if (payload.typ !== 'access') throw new Error('wrong token type');
      req.identity = { userId: payload.sub, orgId: payload.org };
      return true;
    } catch {
      throw unauthorized('INVALID_TOKEN', 'Access token is invalid or expired');
    }
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard, right after authentication: the public demo account is READ-ONLY. Every write is refused here, even on
 * routes that skip tenant resolution (password change, sign-out of all devices, switching organization), on top of the
 * demo role holding only read permissions.
 */
@Injectable()
export class DemoReadOnlyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    if (SAFE_METHODS.has(req.method)) return true;
    const id = req.identity;
    if (!id?.userId || !id.orgId) return true;
    if ((await this.access.membership(id.userId, id.orgId))?.roleKey === DEMO_VIEWER_ROLE) {
      throw forbidden('DEMO_READ_ONLY', 'The demo is read-only: you can browse everything, but changes are disabled. Create an account or request a quote to try changes.');
    }
    return true;
  }
}

/**
 * Guard 2 of 3 (global): WHICH TENANT, and is the caller an active member of it?
 * Builds `req.ctx` (permissions come from the role + per-member overrides).
 */
@Injectable()
export class OrganizationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    if (this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets)) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const id = req.identity;
    if (!id) throw unauthorized();
    if (!id.orgId) throw forbidden('NO_ORGANIZATION', 'This account is not a member of any organization');

    const org = await this.access.organization(id.orgId);
    if (!org) throw forbidden('ORGANIZATION_NOT_FOUND', 'Organization not found');
    if (org.status !== 'ACTIVE') throw forbidden('ORGANIZATION_SUSPENDED', 'This organization is suspended');

    let ctx: AuthContext;
    if (id.userId) {
      const m = await this.access.membership(id.userId, id.orgId);
      if (!m) throw forbidden('NOT_A_MEMBER', 'You are not an active member of this organization');
      ctx = { userId: id.userId, orgId: id.orgId, membershipId: m.membershipId, roleKey: m.roleKey, permissions: m.permissions, modules: org.modules, isPlatformOrg: org.isPlatformOwner };
      if (m.roleKey === 'CLIENT') {
        // Row-level scope: a CLIENT only ever sees the contacts linked to their login.
        const links = await this.prisma.portalAccess.findMany({ where: { userId: id.userId, organizationId: id.orgId }, select: { contactId: true } });
        ctx.contactIds = links.map((l) => l.contactId);
      }
    } else {
      // API key: permissions are the key's scopes (a subset chosen at creation).
      ctx = { apiKeyId: id.apiKeyId, orgId: id.orgId, roleKey: 'API_KEY', permissions: new Set(id.scopes ?? []), modules: org.modules, isPlatformOrg: org.isPlatformOwner };
    }
    ctx.ip = clientIp(req);
    ctx.userAgent = req.headers['user-agent'];
    req.ctx = ctx;
    return true;
  }
}

/**
 * Guard 3 of 3 (global): MAY THEY DO THIS? Checks every `@RequirePermission` key
 * and that the permission's module is switched on for the organization.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const required = this.reflector.getAllAndOverride<PermissionKey[] | undefined>(PERMISSIONS_KEY, targets);
    const req = context.switchToHttp().getRequest<AppRequest>();

    if (!required?.length) {
      // Authenticated, tenant-scoped route with no explicit permission: allowed only if opted out of tenancy.
      if (this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets)) return true;
      throw forbidden('PERMISSION_NOT_DECLARED', 'Route has no permission requirement (deny by default)');
    }
    const ctx = req.ctx;
    if (!ctx) throw unauthorized();

    const missing = required.filter((p) => !ctx.permissions.has(p));
    if (missing.length) throw forbidden('MISSING_PERMISSION', `Missing permission: ${missing.join(', ')}`);

    const override = this.reflector.getAllAndOverride<AppModuleKey | undefined>(MODULE_KEY, targets);
    for (const p of required) {
      const mod = override ?? moduleOfPermission(p);
      if (mod !== 'CORE' && !ctx.modules.has(mod)) throw forbidden('MODULE_DISABLED', `The ${mod} module is disabled for this organization`);
    }
    return true;
  }
}

