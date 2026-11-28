import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { decToCents, money2, rethrowUnique } from './licensing.util.js';
import type { addonBody, addonPatch, planBody, planPatch, priceBody, pricePatch } from './licensing.schemas.js';
import { PlatformService } from './platform.service.js';

const priceDto = (p: { kind: string; currencyCode: string; amount: Prisma.Decimal.Value }) => ({ kind: p.kind, currencyCode: p.currencyCode, amountCents: decToCents(p.amount), amount: money2(p.amount) });

/** Public price list + admin CRUD for plans, prices and add-ons (permission pricing_plan:*). */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: PlatformService,
  ) {}

  // ------------------------------------------------------------------ public

  async publicCatalog() {
    const db = this.prisma.tenant(await this.platform.orgId());
    const [plans, addons] = await Promise.all([
      db.pricingPlan.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { prices: { where: { isActive: true }, orderBy: { kind: 'asc' } } } }),
      db.pricingAddon.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    return {
      plans: plans.map((p) => ({
        key: p.key, model: p.model, name: p.name, tagline: p.tagline, description: p.description, features: p.features ?? [], translations: p.translations ?? {},
        includesSourceCode: p.includesSourceCode, whiteLabel: p.whiteLabel, maxInstallations: p.maxInstallations, maxUsers: p.maxUsers, includedUpdateMonths: p.includedUpdateMonths,
        supportLevel: p.supportLevel, isFeatured: p.isFeatured, prices: p.prices.map(priceDto),
      })),
      addons: addons.map((a) => ({
        key: a.key, name: a.name, description: a.description, appliesTo: a.appliesTo, unit: a.unit, translations: a.translations ?? {}, ...priceDto({ kind: a.kind, currencyCode: a.currencyCode, amount: a.amount }),
      })),
    };
  }

  // ------------------------------------------------------------------ admin: plans

  listPlans(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).pricingPlan.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { prices: { orderBy: [{ kind: 'asc' }, { currencyCode: 'asc' }] } } });
  }

  async createPlan(ctx: AuthContext, b: z.infer<typeof planBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    try {
      return await db.pricingPlan.create({
        data: {
          key: b.key, model: b.model, name: b.name, tagline: b.tagline ?? undefined, description: b.description ?? undefined, features: b.features as never, translations: b.translations as never,
          includesSourceCode: b.includesSourceCode ?? false, whiteLabel: b.whiteLabel ?? true, maxInstallations: b.maxInstallations ?? undefined, maxUsers: b.maxUsers ?? undefined,
          includedUpdateMonths: b.includedUpdateMonths ?? 12, supportLevel: b.supportLevel ?? undefined, isFeatured: b.isFeatured ?? false, isActive: b.isActive ?? true, sortOrder: b.sortOrder ?? 0,
        } as never,
        include: { prices: true },
      });
    } catch (e) {
      return rethrowUnique(e, 'PLAN_KEY_TAKEN', 'A plan with this key already exists');
    }
  }

  async updatePlan(ctx: AuthContext, id: string, b: z.infer<typeof planPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.pricingPlan.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Plan');
    const data = { ...b, features: b.features as never, translations: b.translations as never };
    return db.pricingPlan.update({ where: { id }, data: data as never, include: { prices: true } });
  }

  /** Plans referenced by orders, licenses, hosting or quote requests can only be deactivated. */
  async deletePlan(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const plan = await db.pricingPlan.findUnique({ where: { id }, include: { _count: { select: { orders: true, licenses: true, subscriptions: true, quoteRequests: true } } } });
    if (!plan) throw notFound('Plan');
    const used = Object.values(plan._count).some((n) => n > 0);
    if (used) throw conflict('PLAN_IN_USE', 'This plan has orders, licenses, subscriptions or quote requests. Deactivate it instead of deleting it.');
    await db.pricingPlan.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ------------------------------------------------------------------ admin: prices (scoped through the plan)

  async upsertPrice(ctx: AuthContext, planId: string, b: z.infer<typeof priceBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.pricingPlan.findUnique({ where: { id: planId }, select: { id: true } }))) throw notFound('Plan');
    const currencyCode = b.currencyCode ?? 'USD';
    return db.pricingPrice.upsert({
      where: { planId_kind_currencyCode: { planId, kind: b.kind, currencyCode } },
      update: { amount: D(b.amount), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) },
      create: { planId, kind: b.kind, currencyCode, amount: D(b.amount), isActive: b.isActive ?? true },
    });
  }

  private async ownPrice(ctx: AuthContext, priceId: string) {
    const price = await this.prisma.tenant(ctx.orgId).pricingPrice.findFirst({ where: { id: priceId, plan: { organizationId: ctx.orgId } } });
    if (!price) throw notFound('Price');
    return price;
  }

  async updatePrice(ctx: AuthContext, priceId: string, b: z.infer<typeof pricePatch>) {
    await this.ownPrice(ctx, priceId);
    return this.prisma.tenant(ctx.orgId).pricingPrice.update({ where: { id: priceId }, data: { ...(b.amount !== undefined ? { amount: D(b.amount) } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) } });
  }

  async deletePrice(ctx: AuthContext, priceId: string) {
    await this.ownPrice(ctx, priceId);
    const db = this.prisma.tenant(ctx.orgId);
    if ((await db.licenseOrderItem.count({ where: { priceId } })) > 0) throw conflict('PRICE_IN_USE', 'This price appears on orders. Deactivate it instead of deleting it.');
    await db.pricingPrice.delete({ where: { id: priceId } });
    return { id: priceId, deleted: true };
  }

  // ------------------------------------------------------------------ admin: add-ons

  listAddons(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).pricingAddon.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  }

  async createAddon(ctx: AuthContext, b: z.infer<typeof addonBody>) {
    try {
      return await this.prisma.tenant(ctx.orgId).pricingAddon.create({
        data: { key: b.key, name: b.name, description: b.description ?? undefined, kind: b.kind ?? 'ONE_TIME', appliesTo: b.appliesTo ?? undefined, currencyCode: b.currencyCode ?? 'USD', amount: D(b.amount), unit: b.unit ?? undefined, translations: b.translations as never, isActive: b.isActive ?? true, sortOrder: b.sortOrder ?? 0 } as never,
      });
    } catch (e) {
      return rethrowUnique(e, 'ADDON_KEY_TAKEN', 'An add-on with this key already exists');
    }
  }

  async updateAddon(ctx: AuthContext, id: string, b: z.infer<typeof addonPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.pricingAddon.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Add-on');
    const { amount, ...rest } = b;
    return db.pricingAddon.update({ where: { id }, data: { ...rest, translations: rest.translations as never, ...(amount !== undefined ? { amount: D(amount) } : {}) } as never });
  }

  async deleteAddon(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.pricingAddon.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Add-on');
    if ((await db.licenseOrderItem.count({ where: { addonId: id } })) > 0) throw badRequest('ADDON_IN_USE', 'This add-on appears on orders. Deactivate it instead of deleting it.');
    await db.pricingAddon.delete({ where: { id } });
    return { id, deleted: true };
  }
}
