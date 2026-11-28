import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { forbidden, notFound, unprocessable } from '../common/errors.js';
import { paged, skipTake } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertMembers, can, USER_BRIEF } from './work-common.js';
import type { vaultCreate, vaultListQuery, vaultPatch, vaultSharesBody } from './work.schemas.js';

/** Metadata only. The ciphertext columns are NEVER selected for anything except `reveal`. */
const META = {
  id: true, name: true, type: true, url: true, username: true, keyVersion: true, ownerId: true, createdAt: true, updatedAt: true,
  _count: { select: { shares: true } },
} satisfies Prisma.VaultItemSelect;
type Meta = Prisma.VaultItemGetPayload<{ select: typeof META }>;

/**
 * Encrypted team vault. AES-256-GCM via CryptoService; the DB holds only ciphertext/iv/authTag.
 * Visibility: `vault:manage` sees every item; everyone else sees items they own or that were shared with them.
 * The secret leaves the server ONLY through `reveal`, which is audited (fail-closed: no audit row, no secret).
 * NOTE: the permission catalogue only has `vault:read` / `vault:manage`; a dedicated `vault:reveal` is recommended
 * (see the module report). Until then reveal requires `vault:read` AND ownership/share/manage on the item.
 */
@Injectable()
export class VaultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  private view(i: Meta, ctx: AuthContext) {
    const { _count, ...rest } = i;
    return { ...rest, shareCount: _count.shares, isOwner: i.ownerId === ctx.userId, hasSecret: true };
  }

  private visible(ctx: AuthContext): Prisma.VaultItemWhereInput {
    if (can(ctx, 'vault:manage')) return {};
    if (!ctx.userId) return { id: '__none__' };
    return { OR: [{ ownerId: ctx.userId }, { shares: { some: { userId: ctx.userId } } }] };
  }

  /** Splits `v<ver>.<iv>.<tag>.<ct>` into the three stored columns + key version. */
  private seal(plaintext: string) {
    const [v, iv, authTag, ciphertext] = this.crypto.encrypt(plaintext).split('.');
    return { ciphertext: ciphertext!, iv: iv!, authTag: authTag!, keyVersion: Number((v ?? 'v1').slice(1)) || 1 };
  }

  async list(ctx: AuthContext, q: z.infer<typeof vaultListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.VaultItemWhereInput[] = [this.visible(ctx)];
    if (q.type) and.push({ type: q.type });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { url: contains }, { username: contains }] });
    }
    const where = { AND: and };
    const [rows, total] = await Promise.all([db.vaultItem.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: META, ...skipTake(q) }), db.vaultItem.count({ where })]);
    return paged(rows.map((r) => this.view(r, ctx)), total, q);
  }

  /** Loads an item the caller may see (404 otherwise: existence is not leaked). */
  private async load(ctx: AuthContext, id: string) {
    const i = await this.prisma.tenant(ctx.orgId).vaultItem.findFirst({ where: { AND: [{ id }, this.visible(ctx)] }, select: META });
    if (!i) throw notFound('Vault item');
    return i;
  }

  async get(ctx: AuthContext, id: string) {
    const i = await this.load(ctx, id);
    const base = this.view(i, ctx);
    if (!can(ctx, 'vault:manage')) return { ...base, shares: null };
    const shares = await this.prisma.tenant(ctx.orgId).vaultItemShare.findMany({ where: { itemId: id, item: { organizationId: ctx.orgId } }, include: { user: { select: USER_BRIEF } } });
    return { ...base, shares: shares.map((s) => ({ userId: s.userId, user: s.user })) };
  }

  async create(ctx: AuthContext, b: z.infer<typeof vaultCreate>) {
    if (!ctx.userId) throw unprocessable('USER_REQUIRED', 'Vault items need an owner: sign in as a user');
    const db = this.prisma.tenant(ctx.orgId);
    const i = await db.vaultItem.create({
      data: { name: b.name, type: b.type ?? 'LOGIN', url: b.url ?? null, username: b.username ?? null, ownerId: ctx.userId, ...this.seal(b.secret) } as never,
      select: META,
    });
    return this.view(i, ctx);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof vaultPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.load(ctx, id);
    const i = await db.vaultItem.update({
      where: { id },
      data: { name: b.name, type: b.type, url: b.url, username: b.username, ...(b.secret !== undefined ? this.seal(b.secret) : {}) },
      select: META,
    });
    if (b.secret !== undefined) await this.log(ctx, 'vault.secret_rotate', id);
    return this.view(i, ctx);
  }

  async remove(ctx: AuthContext, id: string) {
    await this.load(ctx, id);
    await this.prisma.tenant(ctx.orgId).vaultItem.deleteMany({ where: { id } });
  }

  async setShares(ctx: AuthContext, id: string, b: z.infer<typeof vaultSharesBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const item = await this.load(ctx, id);
    const userIds = [...new Set(b.userIds)].filter((u) => u !== item.ownerId);
    await assertMembers(db, userIds);
    await db.$transaction(async (tx) => {
      await tx.vaultItemShare.deleteMany({ where: { itemId: id, userId: { notIn: userIds } } });
      if (userIds.length) await tx.vaultItemShare.createMany({ data: userIds.map((userId) => ({ itemId: id, userId })), skipDuplicates: true });
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ reveal (audited)
  private async log(ctx: AuthContext, action: string, entityId: string, changes?: Prisma.InputJsonValue) {
    await this.prisma.activityLog.create({
      data: { organizationId: ctx.orgId, userId: ctx.userId, apiKeyId: ctx.apiKeyId, action, entityType: 'VaultItem', entityId, changes, ipAddress: ctx.ip, userAgent: ctx.userAgent },
    });
  }

  async reveal(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    // Visibility check first: owner, shared user, or vault:manage. Everyone else gets a 404.
    const i = await db.vaultItem.findFirst({ where: { AND: [{ id }, this.visible(ctx)] }, select: { id: true, name: true, ciphertext: true, iv: true, authTag: true, keyVersion: true } });
    if (!i) throw notFound('Vault item');
    if (i.keyVersion !== this.crypto.keyVersion) throw unprocessable('VAULT_KEY_UNAVAILABLE', 'This secret was encrypted with a retired key and cannot be decrypted by this server');
    // Fail closed: if the audit row cannot be written the secret is not released.
    await this.log(ctx, 'vault.reveal', id, { name: i.name });
    let secret: string;
    try {
      secret = this.crypto.decrypt(`v${i.keyVersion}.${i.iv}.${i.authTag}.${i.ciphertext}`);
    } catch {
      throw unprocessable('VAULT_DECRYPT_FAILED', 'The secret could not be decrypted (integrity check failed)');
    }
    return { id: i.id, name: i.name, secret };
  }

  /** Used by the controller for a clear 403 on anonymous API keys trying to reveal. */
  assertUser(ctx: AuthContext) {
    if (!ctx.userId) throw forbidden('USER_REQUIRED', 'Revealing a secret requires a signed-in user');
  }
}
