import { Injectable } from '@nestjs/common';
import { TOGGLEABLE_MODULES, type AppModuleKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { AccessService } from '../common/access.service.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { contrastWithWhite, MIN_TEXT_CONTRAST } from './contrast.js';
import type { OrgPatch } from './org.schemas.js';

const ORG_SELECT = {
  id: true, name: true, slug: true, legalName: true, taxId: true, registrationNumber: true, email: true, phone: true, website: true,
  addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true, country: true, timezone: true, baseCurrencyCode: true,
  defaultLocale: true, dateFormat: true, fiscalYearStartMonth: true, defaultPaymentTermsDays: true, invoiceFooter: true, invoiceTerms: true,
  logoUrl: true, brandPrimaryHex: true, brandAccentHex: true, portalEnabled: true, status: true, createdAt: true, updatedAt: true,
} as const;

/** Canonical IANA zone name, or undefined when the runtime does not know it. */
export function canonicalTimeZone(tz: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  // The Organization row itself is the tenant (it has no organizationId column): addressed by the caller's own id only.
  async get(ctx: AuthContext) {
    const org = await this.prisma.organization.findFirst({ where: { id: ctx.orgId, deletedAt: null }, select: ORG_SELECT });
    if (!org) throw notFound('Organization');
    return org;
  }

  async update(ctx: AuthContext, b: OrgPatch) {
    const current = await this.get(ctx);
    const data: Record<string, unknown> = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));

    if (b.timezone !== undefined) {
      const tz = canonicalTimeZone(b.timezone);
      if (!tz) throw badRequest('INVALID_TIMEZONE', 'Unknown IANA time zone');
      data.timezone = tz;
    }
    if (b.baseCurrencyCode !== undefined && b.baseCurrencyCode !== current.baseCurrencyCode) {
      const cur = await this.prisma.currency.findUnique({ where: { code: b.baseCurrencyCode } });
      if (!cur || !cur.isActive) throw badRequest('INVALID_CURRENCY', 'Unknown or inactive currency');
      // Re-denominating the books after postings would silently change every historical amount.
      if (await this.prisma.tenant(ctx.orgId).journalEntry.count()) throw conflict('BASE_CURRENCY_LOCKED', 'The base currency cannot change once journal entries exist');
    }
    if (b.brandPrimaryHex) {
      const ratio = contrastWithWhite(b.brandPrimaryHex);
      if (ratio < MIN_TEXT_CONTRAST) {
        throw unprocessable('BRAND_CONTRAST_TOO_LOW', `Primary colour must have a contrast ratio of at least ${MIN_TEXT_CONTRAST}:1 against white text (got ${ratio.toFixed(2)}:1)`, { ratio: Number(ratio.toFixed(2)), minimum: MIN_TEXT_CONTRAST });
      }
    }
    if (!Object.keys(data).length) return current;
    return this.prisma.organization.update({ where: { id: ctx.orgId }, data: data as never, select: ORG_SELECT });
  }

  // ------------------------------------------------------------------ modules
  async modules(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).organizationModule.findMany();
    const byModule = new Map(rows.map((r) => [r.module as string, r]));
    return TOGGLEABLE_MODULES.map((m) => ({ module: m, enabled: byModule.get(m)?.enabled ?? false, updatedAt: byModule.get(m)?.updatedAt ?? null }));
  }

  async setModule(ctx: AuthContext, module: AppModuleKey, enabled: boolean) {
    if (!(TOGGLEABLE_MODULES as readonly string[]).includes(module)) throw badRequest('MODULE_NOT_TOGGLEABLE', 'The core module is always on and cannot be toggled');
    const db = this.prisma.tenant(ctx.orgId);
    const row = await db.organizationModule.findFirst({ where: { module: module as never } });
    const saved = row
      ? await db.organizationModule.update({ where: { id: row.id }, data: { enabled, updatedById: ctx.userId } })
      : await db.organizationModule.create({ data: { module: module as never, enabled, updatedById: ctx.userId } as never });
    this.access.invalidate(ctx.orgId);
    return { module, enabled: saved.enabled, updatedAt: saved.updatedAt };
  }
}
