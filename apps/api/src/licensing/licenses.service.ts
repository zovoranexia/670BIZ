import { Injectable } from '@nestjs/common';
import type { ActivationEnvironment, LicenseActivation, Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService, type TenantDb } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { licensePatch, licenseQuery } from './licensing.schemas.js';
import { normalizeDomain } from './licensing.util.js';

/** Non-production bindings (staging / development) do not use a production slot, but are capped. */
export const MAX_NON_PRODUCTION_ACTIVATIONS = 3;

export type BindResult =
  | { ok: true; activation: LicenseActivation; created: boolean; alreadyActive: boolean }
  | { ok: false; reason: 'NOT_ACTIVE' | 'LIMIT' | 'ENV_LIMIT' };

export interface CheckInResult {
  valid: boolean;
  reason?: string;
  status?: string;
  updatesUntil?: string;
  supportUntil?: string;
  updatesActive?: boolean;
  supportActive?: boolean;
  maxInstallations?: number;
  whiteLabel?: boolean;
  signature?: string;
}

@Injectable()
export class LicensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  /** HMAC over (key, contact, plan, issuedAt, installation limit): what installs verify. */
  sign(l: { key: string; contactId: string; issuedAt: Date; maxInstallations: number }, planKey: string): string {
    return this.crypto.licenseSignature([l.key, l.contactId, planKey, l.issuedAt.toISOString(), l.maxInstallations]);
  }

  // ------------------------------------------------------------------ domain binding

  /**
   * Binds a domain to a license under a row lock on the license, so two concurrent
   * activations can never exceed `maxInstallations`. Re-activating a previously
   * deactivated domain reuses its row (UNIQUE licenseId + domain).
   */
  async bindDomain(
    orgId: string,
    licenseId: string,
    domain: string,
    opts: { environment?: ActivationEnvironment; installationId?: string; appVersion?: string; ip?: string } = {},
  ): Promise<BindResult> {
    const environment = opts.environment ?? 'PRODUCTION';
    return this.prisma.tenant(orgId).$transaction(async (tx) => {
      const [lic] = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ status: string; maxInstallations: number }[]>`
        SELECT "status"::text AS status, "maxInstallations" FROM "License" WHERE "id" = ${licenseId} AND "organizationId" = ${orgId} FOR UPDATE`;
      if (!lic || lic.status !== 'ACTIVE') return { ok: false, reason: 'NOT_ACTIVE' } as const;

      const now = new Date();
      const existing = await tx.licenseActivation.findUnique({ where: { licenseId_domain: { licenseId, domain } } });
      if (existing?.status === 'ACTIVE') {
        const activation = await tx.licenseActivation.update({
          where: { id: existing.id },
          data: { lastCheckInAt: now, installationId: existing.installationId ?? opts.installationId, appVersion: opts.appVersion ?? existing.appVersion, ipAddress: opts.ip ?? existing.ipAddress },
        });
        return { ok: true, activation, created: false, alreadyActive: true } as const;
      }

      if (environment === 'PRODUCTION') {
        const used = await tx.licenseActivation.count({ where: { licenseId, status: 'ACTIVE', environment: 'PRODUCTION' } });
        if (used >= lic.maxInstallations) return { ok: false, reason: 'LIMIT' } as const;
      } else {
        const used = await tx.licenseActivation.count({ where: { licenseId, status: 'ACTIVE', environment: { not: 'PRODUCTION' } } });
        if (used >= MAX_NON_PRODUCTION_ACTIVATIONS) return { ok: false, reason: 'ENV_LIMIT' } as const;
      }

      const data = { environment, installationId: opts.installationId, appVersion: opts.appVersion, ipAddress: opts.ip, status: 'ACTIVE' as const, lastCheckInAt: now };
      const activation = existing
        ? await tx.licenseActivation.update({ where: { id: existing.id }, data: { ...data, activatedAt: now, deactivatedAt: null } })
        : await tx.licenseActivation.create({ data: { licenseId, domain, ...data } });
      return { ok: true, activation, created: true, alreadyActive: false } as const;
    }, { timeout: 15_000 });
  }

  /** Soft-deactivation: keeps the row (history) and frees the installation slot. Idempotent. */
  async deactivate(db: TenantDb, licenseId: string, activationId: string) {
    const act = await db.licenseActivation.findFirst({ where: { id: activationId, licenseId } });
    if (!act) throw notFound('Activation');
    if (act.status === 'DEACTIVATED') return act;
    return db.licenseActivation.update({ where: { id: act.id }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } });
  }

  // ------------------------------------------------------------------ public check-in

  /**
   * Called by installed apps. For a perpetual license RUNNING never expires: only updates and
   * support do, so `valid` stays true after `supportUntil` and the dates are reported instead.
   * Every failure (unknown key, forged signature, revoked/suspended, no free slot, bad domain)
   * answers the same generic `valid:false`, so keys cannot be probed.
   */
  async checkIn(input: { key: string; domain: string; installationId?: string; version?: string }, ip?: string): Promise<CheckInResult> {
    const invalid: CheckInResult = { valid: false, reason: 'INVALID_LICENSE' };
    const key = input.key.trim().toUpperCase();
    const license = await this.prisma.license.findUnique({ where: { key }, include: { plan: { select: { key: true } } } });
    if (!license) {
      // Burn comparable time so a missing key is not distinguishable by latency.
      this.crypto.safeEqual(this.crypto.licenseSignature([key, 'x', 'x', 'x', 0]), this.crypto.licenseSignature(['y']));
      return invalid;
    }
    const expected = this.sign(license, license.plan.key);
    if (!this.crypto.safeEqual(expected, license.signature)) return invalid;
    if (license.status !== 'ACTIVE') return invalid;
    const domain = normalizeDomain(input.domain);
    if (!domain) return invalid;

    const bound = await this.bindDomain(license.organizationId, license.id, domain, { environment: 'PRODUCTION', installationId: input.installationId, appVersion: input.version, ip });
    if (!bound.ok) return invalid;
    const now = new Date();
    await this.prisma.license.update({ where: { id: license.id }, data: { lastCheckInAt: now } });
    return {
      valid: true,
      status: license.status,
      updatesUntil: license.updatesUntil.toISOString(),
      supportUntil: license.supportUntil.toISOString(),
      updatesActive: license.updatesUntil > now,
      supportActive: license.supportUntil > now,
      maxInstallations: license.maxInstallations,
      whiteLabel: license.whiteLabel,
      signature: license.signature,
    };
  }

  // ------------------------------------------------------------------ admin

  async list(ctx: AuthContext, q: z.infer<typeof licenseQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.LicenseWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.q ? { OR: [{ key: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }, { contact: { email: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.license.findMany({
        where, orderBy: { createdAt: 'desc' }, ...skipTake(q as PageQuery),
        select: { id: true, key: true, status: true, issuedAt: true, updatesUntil: true, supportUntil: true, maxInstallations: true, lastCheckInAt: true, contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true } }, _count: { select: { activations: { where: { status: 'ACTIVE' } } } } },
      }),
      db.license.count({ where }),
    ]);
    return paged(items.map(({ _count, ...l }) => ({ ...l, activeActivations: _count.activations })), total, q as PageQuery);
  }

  async get(ctx: AuthContext, id: string) {
    const lic = await this.prisma.tenant(ctx.orgId).license.findUnique({
      where: { id },
      include: { contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true, model: true } }, originOrder: { select: { id: true, number: true } }, activations: { orderBy: { activatedAt: 'desc' } }, _count: { select: { downloads: true } } },
    });
    if (!lic) throw notFound('License');
    return lic;
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof licensePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const lic = await db.license.findUnique({ where: { id }, include: { plan: { select: { key: true } } } });
    if (!lic) throw notFound('License');
    const max = b.maxInstallations ?? lic.maxInstallations;
    if (b.maxInstallations !== undefined) {
      const used = await db.licenseActivation.count({ where: { licenseId: id, status: 'ACTIVE', environment: 'PRODUCTION' } });
      if (b.maxInstallations < used) throw conflict('ACTIVATIONS_EXCEED_LIMIT', `${used} production installations are active; deactivate some first`);
    }
    const data: Prisma.LicenseUncheckedUpdateInput = { ...(b as object) };
    // The limit is part of the signed payload: re-sign when it changes.
    if (b.maxInstallations !== undefined) data.signature = this.sign({ ...lic, maxInstallations: max }, lic.plan.key);
    return db.license.update({ where: { id }, data });
  }

  async setStatus(ctx: AuthContext, id: string, action: 'revoke' | 'suspend' | 'reactivate', reason?: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const lic = await db.license.findUnique({ where: { id } });
    if (!lic) throw notFound('License');
    if (lic.status === 'REVOKED') throw conflict('LICENSE_REVOKED', 'A revoked license is final');
    if (action === 'reactivate') {
      if (lic.status === 'ACTIVE') return lic;
      if (!['SUSPENDED', 'EXPIRED'].includes(lic.status)) throw badRequest('INVALID_STATE', `A ${lic.status.toLowerCase()} license cannot be reactivated`);
      return db.license.update({ where: { id }, data: { status: 'ACTIVE' } });
    }
    const status = action === 'revoke' ? 'REVOKED' : 'SUSPENDED';
    if (lic.status === status) return lic;
    const updated = await db.license.update({ where: { id }, data: { status, ...(status === 'REVOKED' ? { revokedAt: new Date(), revokedReason: reason } : { revokedReason: reason }) } });
    // A license can be suspended, reactivated and suspended again: the timestamp keeps each transition a distinct event
    // (the delivery table is unique per endpoint + eventId, so a repeated id would be silently dropped).
    await this.webhooks.emit(ctx.orgId, 'license.revoked', { licenseId: id, key: lic.key, status, reason: reason ?? null }, `license.revoked:${id}:${status}:${updated.updatedAt.getTime()}`);
    return updated;
  }

  async adminDeactivate(ctx: AuthContext, id: string, activationId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.license.findUnique({ where: { id }, select: { id: true } }))) throw notFound('License');
    return this.deactivate(db, id, activationId);
  }
}
