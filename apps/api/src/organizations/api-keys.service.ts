import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { notFound } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertGrantableKeys } from './access-rules.js';

const SAFE = { id: true, name: true, prefix: true, scopes: true, rateLimitPerMin: true, lastUsedAt: true, expiresAt: true, revokedAt: true, createdById: true, createdAt: true } as const;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  list(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).apiKey.findMany({ select: SAFE, orderBy: [{ createdAt: 'desc' }] });
  }

  /**
   * Key format: `670b_<8 hex prefix>_<43-char base64url secret>` (256-bit secret). Only sha256(whole key)
   * and the display prefix are stored; the plaintext is returned exactly once, here.
   */
  async create(ctx: AuthContext, b: { name: string; scopes: string[]; expiresAt?: Date; rateLimitPerMin?: number }) {
    const scopes = assertGrantableKeys(ctx, b.scopes, 'scope'); // subset of the creator's own permissions
    const prefix = `670b_${randomBytes(4).toString('hex')}`;
    const key = `${prefix}_${this.crypto.token(32)}`;
    const row = await this.prisma.tenant(ctx.orgId).apiKey.create({
      data: { name: b.name, prefix, keyHash: this.crypto.sha256(key), scopes, expiresAt: b.expiresAt, rateLimitPerMin: b.rateLimitPerMin, createdById: ctx.userId } as never,
      select: SAFE,
    });
    return { ...row, key };
  }

  /** Idempotent: revoking an already revoked key succeeds. */
  async revoke(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const k = await db.apiKey.findUnique({ where: { id }, select: { id: true, revokedAt: true } });
    if (!k) throw notFound('API key');
    if (!k.revokedAt) await db.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
  }
}
