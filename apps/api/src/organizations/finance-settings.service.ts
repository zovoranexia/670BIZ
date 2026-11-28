import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { exchangeRateCreate, exchangeRateQuery, numberingPatch, taxRateCreate, taxRatePatch } from './finance-settings.schemas.js';

/** Mirrors the defaults of NumberingService, so sequences that were never used still show up (and can be configured) here. */
const KNOWN_SEQUENCES: Record<string, { prefix: string; padding: number }> = {
  INVOICE: { prefix: 'INV-', padding: 5 }, QUOTE: { prefix: 'QUO-', padding: 5 }, SALES_ORDER: { prefix: 'SO-', padding: 5 },
  CREDIT_NOTE: { prefix: 'CN-', padding: 5 }, PAYMENT: { prefix: 'PAY-', padding: 5 }, BILL: { prefix: 'BILL-', padding: 5 },
  PURCHASE_ORDER: { prefix: 'PO-', padding: 5 }, JOURNAL: { prefix: 'JE-', padding: 6 }, TRANSACTION: { prefix: 'TXN-', padding: 5 },
  TRANSFER: { prefix: 'TRF-', padding: 5 }, TICKET: { prefix: 'TCK-', padding: 5 }, CONTRACT: { prefix: 'CTR-', padding: 5 },
};

const taxView = (t: { id: string; name: string; code: string | null; ratePercent: Prisma.Decimal; isCompound: boolean; isDefault: boolean; isActive: boolean; accountId: string | null; createdAt: Date; updatedAt: Date }) => ({
  id: t.id, name: t.name, code: t.code, ratePercent: t.ratePercent.toFixed(4), isCompound: t.isCompound, isDefault: t.isDefault, isActive: t.isActive, accountId: t.accountId, createdAt: t.createdAt, updatedAt: t.updatedAt,
});

const isCode = (e: unknown, code: string) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === code;

/** Tax rates, currencies / exchange rates and document numbering of the caller's organization. */
@Injectable()
export class FinanceSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------ tax rates

  async listTaxRates(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).taxRate.findMany({ orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] });
    return rows.map(taxView);
  }

  private async assertAccount(ctx: AuthContext, accountId: string | null | undefined) {
    if (accountId && !(await this.prisma.tenant(ctx.orgId).account.findFirst({ where: { id: accountId }, select: { id: true } }))) throw badRequest('ACCOUNT_NOT_FOUND', 'Account not found');
  }

  /** Exactly one default per organization: the flag is moved inside one transaction that holds the organization row lock. */
  async createTaxRate(ctx: AuthContext, b: z.infer<typeof taxRateCreate>) {
    await this.assertAccount(ctx, b.accountId);
    try {
      const row = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.orgId} FOR UPDATE`;
        if (b.isDefault) {
          if (b.isActive === false) throw badRequest('DEFAULT_TAX_INACTIVE', 'The default tax rate must be active');
          await tx.taxRate.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
        }
        return tx.taxRate.create({
          data: { name: b.name, code: b.code ?? null, ratePercent: b.ratePercent, isCompound: b.isCompound ?? false, isDefault: b.isDefault ?? false, isActive: b.isActive ?? true, accountId: b.accountId ?? null } as never,
        });
      });
      return taxView(row);
    } catch (e) {
      if (isCode(e, 'P2002')) throw conflict('TAX_RATE_EXISTS', 'A tax rate with this name already exists');
      throw e;
    }
  }

  async updateTaxRate(ctx: AuthContext, id: string, b: z.infer<typeof taxRatePatch>) {
    await this.assertAccount(ctx, b.accountId);
    try {
      const row = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ctx.orgId} FOR UPDATE`;
        const current = await tx.taxRate.findUnique({ where: { id } });
        if (!current) throw notFound('Tax rate');
        const nextActive = b.isActive ?? current.isActive;
        const nextDefault = b.isDefault ?? current.isDefault;
        if (nextDefault && !nextActive) throw badRequest('DEFAULT_TAX_INACTIVE', 'The default tax rate must be active');
        if (b.isDefault) await tx.taxRate.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } });
        const data: Record<string, unknown> = {};
        for (const k of ['name', 'code', 'ratePercent', 'isCompound', 'isDefault', 'isActive', 'accountId'] as const) if (b[k] !== undefined) data[k] = b[k];
        return tx.taxRate.update({ where: { id }, data: data as never });
      });
      return taxView(row);
    } catch (e) {
      if (isCode(e, 'P2002')) throw conflict('TAX_RATE_EXISTS', 'A tax rate with this name already exists');
      throw e;
    }
  }

  async removeTaxRate(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const row = await db.taxRate.findUnique({ where: { id } });
    if (!row) throw notFound('Tax rate');
    if (row.isDefault) throw conflict('TAX_RATE_IS_DEFAULT', 'Choose another default tax rate before deleting this one');
    try {
      await db.taxRate.delete({ where: { id } });
    } catch (e) {
      // Referenced by products / document lines: history must keep pointing at it, so it can only be deactivated.
      if (isCode(e, 'P2003') || isCode(e, 'P2014')) throw conflict('TAX_RATE_IN_USE', 'This tax rate is used by existing records; deactivate it instead');
      throw e;
    }
  }

  // ------------------------------------------------------------------ currencies

  async listCurrencies(ctx: AuthContext) {
    const [currencies, org] = await Promise.all([
      this.prisma.currency.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } }),
    ]);
    // Currency is a global catalogue (ISO 4217): the active flag is platform-wide and read-only here.
    return currencies.map((c) => ({ ...c, isBase: c.code === org?.baseCurrencyCode }));
  }

  async listExchangeRates(ctx: AuthContext, q: z.infer<typeof exchangeRateQuery>) {
    const where = { ...(q.fromCode ? { fromCode: q.fromCode } : {}), ...(q.toCode ? { toCode: q.toCode } : {}) };
    const db = this.prisma.tenant(ctx.orgId);
    const [rows, total] = await Promise.all([
      db.exchangeRate.findMany({ where, orderBy: [{ effectiveDate: 'desc' }, { fromCode: 'asc' }, { toCode: 'asc' }], ...skipTake(q) }),
      db.exchangeRate.count({ where }),
    ]);
    return paged(rows.map((r) => ({ id: r.id, fromCode: r.fromCode, toCode: r.toCode, rate: r.rate.toFixed(8), effectiveDate: r.effectiveDate.toISOString().slice(0, 10), source: r.source, createdAt: r.createdAt })), total, q);
  }

  async createExchangeRate(ctx: AuthContext, b: z.infer<typeof exchangeRateCreate>) {
    if (b.fromCode === b.toCode) throw badRequest('SAME_CURRENCY', 'Choose two different currencies');
    const found = await this.prisma.currency.findMany({ where: { code: { in: [b.fromCode, b.toCode] } }, select: { code: true, isActive: true } });
    if (found.length !== 2) throw badRequest('INVALID_CURRENCY', 'Unknown currency');
    if (found.some((c) => !c.isActive)) throw badRequest('INVALID_CURRENCY', 'Inactive currency');
    try {
      const r = await this.prisma.tenant(ctx.orgId).exchangeRate.create({ data: { fromCode: b.fromCode, toCode: b.toCode, rate: b.rate, effectiveDate: new Date(`${b.effectiveDate}T00:00:00.000Z`), source: b.source ?? 'manual' } as never });
      return { id: r.id, fromCode: r.fromCode, toCode: r.toCode, rate: r.rate.toFixed(8), effectiveDate: b.effectiveDate, source: r.source, createdAt: r.createdAt };
    } catch (e) {
      if (isCode(e, 'P2002')) throw conflict('RATE_EXISTS', 'A rate for this currency pair and date already exists');
      throw e;
    }
  }

  async removeExchangeRate(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.exchangeRate.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Exchange rate');
    await db.exchangeRate.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ numbering

  async listNumbering(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).numberSequence.findMany({ orderBy: { key: 'asc' } });
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const view = (key: string, r?: (typeof rows)[number]) => {
      const d = KNOWN_SEQUENCES[key] ?? { prefix: `${key}-`, padding: 5 };
      const prefix = r?.prefix ?? d.prefix;
      const suffix = r?.suffix ?? '';
      const padding = r?.padding ?? d.padding;
      const next = r?.nextNumber ?? 1;
      return { key, prefix, suffix, padding, nextNumber: next, resetPeriod: r?.resetPeriod ?? 'NEVER', started: !!r, example: `${prefix}${String(next).padStart(padding, '0')}${suffix}` };
    };
    const keys = [...new Set([...Object.keys(KNOWN_SEQUENCES), ...rows.map((r) => r.key)])].sort();
    return keys.map((k) => view(k, byKey.get(k)));
  }

  async updateNumbering(ctx: AuthContext, key: string, b: z.infer<typeof numberingPatch>) {
    if (!(key in KNOWN_SEQUENCES) && !(await this.prisma.tenant(ctx.orgId).numberSequence.findFirst({ where: { key }, select: { id: true } }))) throw notFound('Numbering sequence');
    const d = KNOWN_SEQUENCES[key] ?? { prefix: `${key}-`, padding: 5 };
    const db = this.prisma.tenant(ctx.orgId);
    // Same row the NumberingService increments; created with the same deterministic id so both paths agree.
    await this.prisma.$executeRaw`
      INSERT INTO "NumberSequence" ("id","organizationId","key","prefix","padding","nextNumber","updatedAt")
      VALUES (${`seq_${ctx.orgId}_${key}`}, ${ctx.orgId}, ${key}, ${d.prefix}, ${d.padding}, 1, now())
      ON CONFLICT ("organizationId","key") DO NOTHING`;
    if (b.nextNumber !== undefined) {
      const moved = await db.numberSequence.updateMany({ where: { key, nextNumber: { lte: b.nextNumber } }, data: { nextNumber: b.nextNumber } });
      if (moved.count !== 1) throw conflict('NUMBER_ALREADY_ISSUED', 'The next number cannot be lower than the current one: that could re-issue an existing document number');
    }
    const data: Record<string, unknown> = {};
    for (const k of ['prefix', 'suffix', 'padding', 'resetPeriod'] as const) if (b[k] !== undefined) data[k] = b[k];
    if (b.resetPeriod !== undefined) {
      // A different reset period invalidates the stored period marker: clear it so the sequence adopts the current
      // period and keeps counting (a stale "2026" marker under MONTHLY would restart the numbers at 1).
      const current = await db.numberSequence.findFirst({ where: { key }, select: { resetPeriod: true } });
      if (current?.resetPeriod !== b.resetPeriod) data.lastResetKey = null;
    }
    if (Object.keys(data).length) await db.numberSequence.updateMany({ where: { key }, data: data as never });
    return (await this.listNumbering(ctx)).find((s) => s.key === key)!;
  }
}
