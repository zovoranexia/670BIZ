import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { D, ZERO } from '../common/money.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import type { warehouseCreate, warehousePatch } from './inventory.schemas.js';
import { out } from './shared.js';

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService) {}

  private async lock(tx: TenantTx, orgId: string) {
    await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`warehouses:${orgId}`}))`;
  }

  private async stats(orgId: string) {
    const rows = await this.prisma.$queryRaw<{ warehouseId: string; skus: bigint; units: Prisma.Decimal; value: Prisma.Decimal }[]>(Prisma.sql`
      SELECT l."warehouseId", COUNT(*) FILTER (WHERE l."quantity" <> 0) AS skus, COALESCE(SUM(l."quantity"), 0) AS units, COALESCE(SUM(ROUND(l."quantity" * l."averageCost", 4)), 0) AS value
      FROM "StockLevel" l JOIN "Product" p ON p."id" = l."productId"
      WHERE l."organizationId" = ${orgId} AND p."deletedAt" IS NULL GROUP BY l."warehouseId"`);
    return new Map(rows.map((r) => [r.warehouseId, { products: Number(r.skus), units: D(r.units), value: D(r.value) }]));
  }

  async list(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [rows, stats] = await Promise.all([db.warehouse.findMany({ orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] }), this.stats(ctx.orgId)]);
    return out(rows.map((w) => ({ ...w, stock: stats.get(w.id) ?? { products: 0, units: ZERO, value: ZERO } })));
  }

  async get(ctx: AuthContext, id: string) {
    const w = (await this.list(ctx)).find((x) => x.id === id);
    if (!w) throw notFound('Warehouse');
    return w;
  }

  private async assertCode(tx: TenantTx, code: string, selfId?: string) {
    const dup = await tx.warehouse.findFirst({ where: { code: { equals: code, mode: 'insensitive' }, ...(selfId ? { id: { not: selfId } } : {}) }, select: { id: true } });
    if (dup) throw conflict('DUPLICATE_CODE', `Warehouse code "${code}" is already in use`);
  }

  async create(ctx: AuthContext, b: z.infer<typeof warehouseCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      await this.assertCode(tx, b.code);
      const first = (await tx.warehouse.count()) === 0;
      const makeDefault = first || b.isDefault === true;
      if (makeDefault) await tx.warehouse.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      return (await tx.warehouse.create({ data: { name: b.name, code: b.code, address: b.address ?? null, isDefault: makeDefault } as never })).id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof warehousePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      const cur = await tx.warehouse.findFirst({ where: { id } });
      if (!cur) throw notFound('Warehouse');
      if (b.code && b.code !== cur.code) await this.assertCode(tx, b.code, id);
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) if (v !== undefined && k !== 'isDefault' && k !== 'isActive') data[k] = v;

      if (b.isDefault === false && cur.isDefault) throw conflict('DEFAULT_REQUIRED', 'There must always be one default warehouse. Make another warehouse the default instead.');
      if (b.isActive === false && cur.isActive) {
        if (cur.isDefault && b.isDefault !== false) throw conflict('DEFAULT_WAREHOUSE', 'The default warehouse cannot be deactivated. Make another warehouse the default first.');
        const stocked = await tx.stockLevel.count({ where: { warehouseId: id, quantity: { not: 0 } } });
        if (stocked) throw conflict('WAREHOUSE_NOT_EMPTY', `This warehouse still holds stock for ${stocked} product(s). Transfer or adjust it to zero before deactivating.`, { products: stocked });
        data.isActive = false;
      }
      if (b.isActive === true) data.isActive = true;
      if (b.isDefault === true && !cur.isDefault) {
        if ((b.isActive ?? cur.isActive) === false) throw conflict('WAREHOUSE_INACTIVE', 'An inactive warehouse cannot be the default');
        await tx.warehouse.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
        data.isDefault = true;
      }
      if (Object.keys(data).length) await tx.warehouse.update({ where: { id }, data: data as never });
    });
    return this.get(ctx, id);
  }

  async makeDefault(ctx: AuthContext, id: string) {
    return this.update(ctx, id, { isDefault: true });
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      await this.lock(tx, ctx.orgId);
      const cur = await tx.warehouse.findFirst({ where: { id } });
      if (!cur) throw notFound('Warehouse');
      if (cur.isDefault) throw conflict('DEFAULT_WAREHOUSE', 'The default warehouse cannot be deleted. Make another warehouse the default first.');
      const [moves, stocked, orders, registers] = await Promise.all([
        tx.stockMovement.count({ where: { warehouseId: id } }),
        tx.stockLevel.count({ where: { warehouseId: id, quantity: { not: 0 } } }),
        tx.purchaseOrder.count({ where: { warehouseId: id } }),
        tx.posRegister.count({ where: { warehouseId: id } }),
      ]);
      if (stocked || moves || orders || registers) throw conflict('WAREHOUSE_IN_USE', 'This warehouse has stock history or is referenced by orders or registers. Deactivate it instead.');
      await tx.stockLevel.deleteMany({ where: { warehouseId: id } });
      await tx.warehouse.delete({ where: { id } });
    });
  }
}
