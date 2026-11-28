import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { artifactBody, releaseBody, releasePatch, releaseQuery } from './licensing.schemas.js';
import { plain, rethrowUnique } from './licensing.util.js';

/** Release archives: staff CRUD (metadata only) and safe resolution of artifact files on disk. */
@Injectable()
export class ReleasesService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
  ) {}

  async list(ctx: AuthContext, q: z.infer<typeof releaseQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.ReleaseWhereInput = {
      ...(q.published ? { isPublished: q.published === 'true' } : {}),
      ...(q.q ? { OR: [{ version: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.release.findMany({ where, orderBy: { createdAt: 'desc' }, include: { artifacts: true }, ...skipTake(q as PageQuery) }),
      db.release.count({ where }),
    ]);
    return plain(paged(items, total, q as PageQuery));
  }

  async get(ctx: AuthContext, id: string) {
    const r = await this.prisma.tenant(ctx.orgId).release.findUnique({ where: { id }, include: { artifacts: true, _count: { select: { downloads: true } } } });
    if (!r) throw notFound('Release');
    return plain(r);
  }

  async create(ctx: AuthContext, b: z.infer<typeof releaseBody>) {
    try {
      return plain(await this.prisma.tenant(ctx.orgId).release.create({ data: { version: b.version, channel: b.channel ?? 'STABLE', title: b.title, releaseNotes: b.releaseNotes, requirements: b.requirements as never, createdById: ctx.userId } as never, include: { artifacts: true } }));
    } catch (e) {
      return rethrowUnique(e, 'RELEASE_VERSION_TAKEN', 'A release with this version already exists');
    }
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof releasePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.release.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Release');
    return plain(await db.release.update({ where: { id }, data: { ...b, requirements: b.requirements as never } as never, include: { artifacts: true } }));
  }

  /** Publishing stamps `publishedAt` (the moment that decides who is entitled: publishedAt <= license.updatesUntil). */
  async publish(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.release.findUnique({ where: { id }, include: { _count: { select: { artifacts: true } } } });
    if (!r) throw notFound('Release');
    if (r.isPublished) return this.get(ctx, id);
    if (r._count.artifacts === 0) throw conflict('RELEASE_EMPTY', 'Add at least one artifact before publishing');
    await db.release.update({ where: { id }, data: { isPublished: true, publishedAt: r.publishedAt ?? new Date() } });
    return this.get(ctx, id);
  }

  async unpublish(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.release.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Release');
    await db.release.update({ where: { id }, data: { isPublished: false } });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.release.findUnique({ where: { id }, include: { _count: { select: { downloads: true } } } });
    if (!r) throw notFound('Release');
    if (r.isPublished || r._count.downloads > 0) throw conflict('RELEASE_IN_USE', 'Published or downloaded releases cannot be deleted; unpublish it instead');
    await db.release.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ------------------------------------------------------------------ artifacts (metadata only)

  async addArtifact(ctx: AuthContext, releaseId: string, b: z.infer<typeof artifactBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.release.findUnique({ where: { id: releaseId }, select: { id: true } }))) throw notFound('Release');
    const a = await db.releaseArtifact.create({ data: { releaseId, kind: b.kind, filename: b.filename, storageKey: b.storageKey, sizeBytes: BigInt(b.sizeBytes), sha256: b.sha256 } });
    return plain(a);
  }

  async removeArtifact(ctx: AuthContext, releaseId: string, artifactId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.release.findUnique({ where: { id: releaseId }, select: { id: true } }))) throw notFound('Release');
    const a = await db.releaseArtifact.findFirst({ where: { id: artifactId, releaseId }, include: { _count: { select: { downloads: true } } } });
    if (!a) throw notFound('Artifact');
    if (a._count.downloads > 0) throw conflict('ARTIFACT_DOWNLOADED', 'This artifact has been downloaded and is kept for the audit trail');
    await db.releaseArtifact.delete({ where: { id: a.id } });
    return { id: a.id, deleted: true };
  }

  // ------------------------------------------------------------------ file resolution

  /**
   * Maps an artifact's storageKey to a file under RELEASES_PATH. Rejects absolute paths, `..`
   * traversal and symlinks that escape the root (the real path must stay inside the real root).
   */
  async resolveFile(storageKey: string): Promise<{ path: string; size: number }> {
    if (!storageKey || storageKey.includes('\0')) throw badRequest('INVALID_STORAGE_PATH', 'Invalid file location');
    const root = resolve(this.env.RELEASES_PATH);
    const inside = (base: string, target: string) => {
      const rel = relative(base, target);
      return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
    };
    const full = resolve(root, storageKey);
    if (!inside(root, full)) throw badRequest('INVALID_STORAGE_PATH', 'Invalid file location');
    try {
      const [realRoot, realFull] = await Promise.all([realpath(root), realpath(full)]);
      if (!inside(realRoot, realFull)) throw badRequest('INVALID_STORAGE_PATH', 'Invalid file location');
      const s = await stat(realFull);
      if (!s.isFile()) throw notFound('File');
      return { path: realFull, size: s.size };
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT' || (e as { code?: string }).code === 'ENOTDIR') throw notFound('File');
      throw e;
    }
  }
}
