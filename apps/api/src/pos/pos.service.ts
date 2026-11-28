import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { asLedgerTx, LedgerService } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { paged, skipTake, toDate, todayStr, type PageQuery } from '../common/pagination.js';
import { PrismaService, type TenantDb, type TenantTx } from '../prisma/prisma.service.js';
import type { z } from 'zod';
import type { cashMovementBody, catalogQuery, closeSessionBody, holdBody, openSessionBody, registerBody, registerPatch, sessionQuery } from './pos.schemas.js';

export type PosDb = TenantDb | TenantTx;

const COUNTED = ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as never[];
const HOLD_ENTITY = 'PosHold';

/** Postgres advisory lock held until the surrounding transaction ends: serialises work on one logical key. */
export async function advisoryLock(tx: TenantTx, key: string) {
  await (tx as unknown as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Locks the session row. `share` lets many sales run at once while still blocking a concurrent close. */
export async function lockSession(tx: TenantTx, orgId: string, id: string, mode: 'share' | 'update') {
  const client = tx as unknown as Prisma.TransactionClient;
  const rows = mode === 'update'
    ? await client.$queryRaw<{ id: string; status: string; registerId: string; openingCash: Dec }[]>`SELECT "id","status"::text AS status,"registerId","openingCash" FROM "PosSession" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`
    : await client.$queryRaw<{ id: string; status: string; registerId: string; openingCash: Dec }[]>`SELECT "id","status"::text AS status,"registerId","openingCash" FROM "PosSession" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR SHARE`;
  if (!rows[0]) throw notFound('POS session');
  return rows[0];
}

/** The cash drawer's bank/cash account for a register: its own, else the first active CASH-type account. */
export async function drawerAccount(db: PosDb, register: { defaultBankAccountId: string | null }) {
  const bank = register.defaultBankAccountId
    ? await db.bankAccount.findFirst({ where: { id: register.defaultBankAccountId, isActive: true } })
    : await db.bankAccount.findFirst({ where: { type: 'CASH', isActive: true }, orderBy: { createdAt: 'asc' } });
  if (!bank) throw unprocessable('NO_CASH_ACCOUNT', 'This register has no active cash account. Set a default cash account on the register.');
  return bank;
}

@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  // ------------------------------------------------------------------ registers

  private async validateRefs(db: PosDb, dto: { warehouseId?: string | null; defaultBankAccountId?: string | null }) {
    if (dto.warehouseId && !(await db.warehouse.findFirst({ where: { id: dto.warehouseId, isActive: true }, select: { id: true } }))) throw badRequest('WAREHOUSE_NOT_FOUND', 'Warehouse not found or inactive');
    if (dto.defaultBankAccountId && !(await db.bankAccount.findFirst({ where: { id: dto.defaultBankAccountId, isActive: true }, select: { id: true } }))) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Cash account not found or inactive');
  }

  async listRegisters(ctx: AuthContext, q: PageQuery & { active?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PosRegisterWhereInput = { ...(q.active ? { isActive: q.active === 'true' } : {}), ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}) };
    const [items, total] = await Promise.all([
      db.posRegister.findMany({ where, orderBy: { name: 'asc' }, include: { warehouse: { select: { id: true, name: true } }, defaultBankAccount: { select: { id: true, name: true, type: true } } }, ...skipTake(q) }),
      db.posRegister.count({ where }),
    ]);
    const open = items.length ? await db.posSession.findMany({ where: { registerId: { in: items.map((r) => r.id) }, status: 'OPEN' } }) : [];
    const users = open.length ? await this.prisma.user.findMany({ where: { id: { in: open.map((s) => s.openedById) } }, select: { id: true, name: true } }) : [];
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    return {
      ...paged(items.map((r) => {
        const s = open.find((x) => x.registerId === r.id);
        return { ...r, openSession: s ? { id: s.id, openedAt: s.openedAt, openedById: s.openedById, openedByName: users.find((u) => u.id === s.openedById)?.name ?? null, openingCash: s.openingCash } : null };
      }), total, q),
      /** Currency every till amount is in (documents are posted in the base currency). */
      currencyCode: org.baseCurrencyCode,
    };
  }

  async getRegister(ctx: AuthContext, id: string) {
    const r = await this.prisma.tenant(ctx.orgId).posRegister.findUnique({ where: { id }, include: { warehouse: { select: { id: true, name: true } }, defaultBankAccount: { select: { id: true, name: true, type: true } } } });
    if (!r) throw notFound('Register');
    return r;
  }

  async createRegister(ctx: AuthContext, dto: z.infer<typeof registerBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.validateRefs(db, dto);
    try {
      const r = await db.posRegister.create({ data: { name: dto.name, code: dto.code, warehouseId: dto.warehouseId ?? undefined, defaultBankAccountId: dto.defaultBankAccountId ?? undefined, receiptHeader: dto.receiptHeader ?? undefined, receiptFooter: dto.receiptFooter ?? undefined, isActive: dto.isActive ?? true } as never });
      return this.getRegister(ctx, r.id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('REGISTER_CODE_TAKEN', `A register with code "${dto.code}" already exists`);
      throw e;
    }
  }

  async updateRegister(ctx: AuthContext, id: string, dto: z.infer<typeof registerPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.getRegister(ctx, id);
    await this.validateRefs(db, dto);
    if (dto.isActive === false && (await db.posSession.count({ where: { registerId: id, status: 'OPEN' } }))) throw conflict('REGISTER_HAS_OPEN_SESSION', 'Close the open shift before deactivating this register');
    const data: Record<string, unknown> = {};
    for (const k of ['name', 'code', 'warehouseId', 'defaultBankAccountId', 'receiptHeader', 'receiptFooter', 'isActive'] as const) if (dto[k] !== undefined) data[k] = dto[k];
    try {
      await db.posRegister.update({ where: { id }, data });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('REGISTER_CODE_TAKEN', `A register with code "${dto.code}" already exists`);
      throw e;
    }
    return this.getRegister(ctx, id);
  }

  async deleteRegister(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.getRegister(ctx, id);
    if (await db.posSession.count({ where: { registerId: id } })) throw conflict('REGISTER_HAS_HISTORY', 'A register with shifts cannot be deleted; deactivate it instead');
    await db.posRegister.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ sessions

  private async userNames(ids: (string | null | undefined)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  async listSessions(ctx: AuthContext, q: z.infer<typeof sessionQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PosSessionWhereInput = { ...(q.registerId ? { registerId: q.registerId } : {}), ...(q.status ? { status: q.status } : {}) };
    const [items, total] = await Promise.all([
      db.posSession.findMany({ where, orderBy: { openedAt: 'desc' }, include: { register: { select: { id: true, name: true, code: true } } }, ...skipTake(q) }),
      db.posSession.count({ where }),
    ]);
    const names = await this.userNames(items.flatMap((s) => [s.openedById, s.closedById]));
    return paged(items.map((s) => ({ ...s, openedByName: names.get(s.openedById) ?? null, closedByName: s.closedById ? names.get(s.closedById) ?? null : null })), total, q);
  }

  async openSession(ctx: AuthContext, dto: z.infer<typeof openSessionBody>) {
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'A shift must be opened by a signed-in user');
    const db = this.prisma.tenant(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      await advisoryLock(tx, `pos-open:${ctx.orgId}:${dto.registerId}`);
      const register = await tx.posRegister.findUnique({ where: { id: dto.registerId } });
      if (!register) throw notFound('Register');
      if (!register.isActive) throw conflict('REGISTER_INACTIVE', 'This register is inactive');
      const existing = await tx.posSession.findFirst({ where: { registerId: register.id, status: 'OPEN' }, select: { id: true } });
      if (existing) throw conflict('SESSION_ALREADY_OPEN', 'A shift is already open on this register', { sessionId: existing.id });
      await drawerAccount(tx, register); // fail early when the drawer has no cash account
      const s = await tx.posSession.create({ data: { registerId: register.id, openedById: ctx.userId!, openingCash: D(dto.openingCash), notes: dto.notes } as never });
      return s.id;
    });
    return this.summary(ctx, id);
  }

  /** The open shift of a register (or null): what the till screen loads first. */
  async currentSession(ctx: AuthContext, registerId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const s = await db.posSession.findFirst({ where: { registerId, status: 'OPEN' }, select: { id: true } });
    return s ? this.summary(ctx, s.id) : null;
  }

  async addCashMovement(ctx: AuthContext, sessionId: string, dto: z.infer<typeof cashMovementBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const amount = r4(dto.amount);
    const movementId = await db.$transaction(async (tx) => {
      const locked = await lockSession(tx, ctx.orgId, sessionId, 'share');
      if (locked.status !== 'OPEN') throw conflict('SESSION_CLOSED', 'This shift is closed');
      await advisoryLock(tx, `pos-cash:${sessionId}`); // two simultaneous pay-outs cannot both pass the drawer check
      const register = await tx.posRegister.findUniqueOrThrow({ where: { id: locked.registerId } });
      const drawer = await drawerAccount(tx, register);
      if (dto.type === 'OUT') {
        const { expectedCash } = await this.cashPosition(tx, ctx.orgId, sessionId, locked.openingCash);
        if (amount.greaterThan(expectedCash)) throw unprocessable('INSUFFICIENT_DRAWER_CASH', `The drawer holds ${expectedCash.toFixed(4)}; cannot pay out ${amount.toFixed(4)}`, { expectedCash: expectedCash.toFixed(4) });
      }
      const counter = dto.accountId ?? (dto.type === 'IN' ? 'UNCATEGORIZED_INCOME' : 'UNCATEGORIZED_EXPENSE');
      const memo = `POS cash ${dto.type === 'IN' ? 'in' : 'out'}: ${dto.reason}`;
      const entry = await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId, date: toDate(todayStr()), memo, sourceType: 'POS', sourceId: sessionId, postingKey: `POSCASH:${sessionId}:${randomUUID()}`, createdById: ctx.userId,
        lines: dto.type === 'IN'
          ? [{ account: drawer.accountId, debit: amount, description: memo }, { account: counter, credit: amount, description: memo }]
          : [{ account: counter, debit: amount, description: memo }, { account: drawer.accountId, credit: amount, description: memo }],
      });
      return entry.id;
    });
    return { id: movementId, summary: await this.summary(ctx, sessionId) };
  }

  /** Cash movements (paid in / paid out) of a shift, read back from the ledger entries that carry them. */
  private async movements(db: PosDb, orgId: string, sessionId: string) {
    const entries = await db.journalEntry.findMany({ where: { sourceType: 'POS', sourceId: sessionId, postingKey: { startsWith: `POSCASH:${sessionId}:` } }, include: { lines: { select: { debit: true } } }, orderBy: { postedAt: 'asc' } });
    return entries.map((e) => {
      const isIn = (e.memo ?? '').startsWith('POS cash in:');
      return { id: e.id, type: isIn ? ('IN' as const) : ('OUT' as const), amount: e.lines.reduce<Dec>((s, l) => s.plus(l.debit), ZERO), reason: (e.memo ?? '').replace(/^POS cash (in|out): /, ''), at: e.postedAt, byUserId: e.createdById };
    });
  }

  /** Cash that should be in the drawer right now: float + cash sales - cash refunds + paid in - paid out. */
  private async cashPosition(db: PosDb, orgId: string, sessionId: string, openingCash: Dec) {
    const [pay, moves] = await Promise.all([
      db.payment.groupBy({ by: ['direction'], where: { posSessionId: sessionId, method: 'CASH', status: { in: COUNTED } }, _sum: { amount: true } }),
      this.movements(db, orgId, sessionId),
    ]);
    const cashSales = D(pay.find((p) => p.direction === 'INBOUND')?._sum.amount ?? 0);
    const cashRefunds = D(pay.find((p) => p.direction === 'OUTBOUND')?._sum.amount ?? 0);
    const cashIn = moves.filter((m) => m.type === 'IN').reduce<Dec>((s, m) => s.plus(m.amount), ZERO);
    const cashOut = moves.filter((m) => m.type === 'OUT').reduce<Dec>((s, m) => s.plus(m.amount), ZERO);
    return { openingCash: D(openingCash), cashSales, cashRefunds, cashIn, cashOut, expectedCash: D(openingCash).plus(cashSales).minus(cashRefunds).plus(cashIn).minus(cashOut), movements: moves };
  }

  /** Shift summary: the live view of an open shift and, once closed, the Z-report. */
  async summary(ctx: AuthContext, sessionId: string) {
    return this.summaryIn(this.prisma.tenant(ctx.orgId), ctx.orgId, sessionId);
  }

  async summaryIn(db: PosDb, orgId: string, sessionId: string) {
    const s = await db.posSession.findUnique({ where: { id: sessionId }, include: { register: { include: { warehouse: { select: { id: true, name: true } }, defaultBankAccount: { select: { id: true, name: true } } } } } });
    if (!s) throw notFound('POS session');
    const [sales, byMethod, cash, names] = await Promise.all([
      db.invoice.aggregate({ where: { posSessionId: sessionId, source: 'POS', status: { not: 'VOID' } }, _count: { _all: true }, _sum: { subtotal: true, discountTotal: true, taxTotal: true, total: true } }),
      db.payment.groupBy({ by: ['direction', 'method'], where: { posSessionId: sessionId, status: { in: COUNTED } }, _count: { _all: true }, _sum: { amount: true } }),
      this.cashPosition(db, orgId, sessionId, s.openingCash),
      this.userNames([s.openedById, s.closedById]),
    ]);
    const tenders = new Map<string, { method: string; received: Dec; refunded: Dec; count: number }>();
    for (const p of byMethod) {
      const row = tenders.get(p.method) ?? { method: p.method, received: ZERO, refunded: ZERO, count: 0 };
      if (p.direction === 'INBOUND') { row.received = row.received.plus(p._sum.amount ?? 0); row.count += p._count._all; } else row.refunded = row.refunded.plus(p._sum.amount ?? 0);
      tenders.set(p.method, row);
    }
    const refundsTotal = [...tenders.values()].reduce<Dec>((a, t) => a.plus(t.refunded), ZERO);
    const received = [...tenders.values()].reduce<Dec>((a, t) => a.plus(t.received), ZERO);
    const closed = s.status === 'CLOSED';
    const fmt = (v: Dec) => v.toFixed(4);
    return {
      id: s.id, status: s.status, register: { id: s.register.id, name: s.register.name, code: s.register.code, warehouse: s.register.warehouse, defaultBankAccount: s.register.defaultBankAccount },
      openedAt: s.openedAt, openedById: s.openedById, openedByName: names.get(s.openedById) ?? null, closedAt: s.closedAt, closedById: s.closedById, closedByName: s.closedById ? names.get(s.closedById) ?? null : null, notes: s.notes,
      sales: { count: sales._count._all, subtotal: fmt(D(sales._sum.subtotal ?? 0)), discounts: fmt(D(sales._sum.discountTotal ?? 0)), tax: fmt(D(sales._sum.taxTotal ?? 0)), total: fmt(D(sales._sum.total ?? 0)) },
      tenders: [...tenders.values()].map((t) => ({ method: t.method, count: t.count, received: fmt(t.received), refunded: fmt(t.refunded), net: fmt(t.received.minus(t.refunded)) })),
      refunds: fmt(refundsTotal), netCollected: fmt(received.minus(refundsTotal)),
      cash: {
        openingCash: fmt(cash.openingCash), cashSales: fmt(cash.cashSales), cashRefunds: fmt(cash.cashRefunds), cashIn: fmt(cash.cashIn), cashOut: fmt(cash.cashOut),
        expectedCash: fmt(closed && s.expectedCash ? D(s.expectedCash) : cash.expectedCash),
        countedCash: s.countedCash === null ? null : fmt(D(s.countedCash)), variance: s.cashVariance === null ? null : fmt(D(s.cashVariance)),
      },
      movements: cash.movements.map((m) => ({ ...m, amount: fmt(m.amount), byName: m.byUserId ? names.get(m.byUserId) ?? null : null })),
    };
  }

  async closeSession(ctx: AuthContext, sessionId: string, dto: z.infer<typeof closeSessionBody>) {
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'A shift must be closed by a signed-in user');
    const db = this.prisma.tenant(ctx.orgId);
    const counted = r4(dto.countedCash);
    await db.$transaction(async (tx) => {
      const locked = await lockSession(tx, ctx.orgId, sessionId, 'update'); // waits for in-flight sales, blocks new ones
      if (locked.status !== 'OPEN') throw conflict('SESSION_CLOSED', 'This shift is already closed');
      const register = await tx.posRegister.findUniqueOrThrow({ where: { id: locked.registerId } });
      const drawer = await drawerAccount(tx, register);
      const { expectedCash } = await this.cashPosition(tx, ctx.orgId, sessionId, locked.openingCash);
      const variance = counted.minus(expectedCash);
      if (!variance.isZero()) {
        // Cash over/short goes to Rounding Differences: short = expense (Dr), over = negative expense (Cr).
        const short = variance.isNegative();
        const amount = variance.abs();
        const memo = `POS cash ${short ? 'short' : 'over'} on closing shift`;
        await this.ledger.post(asLedgerTx(tx), {
          organizationId: ctx.orgId, date: toDate(todayStr()), memo, sourceType: 'POS', sourceId: sessionId, postingKey: `POSVAR:${sessionId}`, createdById: ctx.userId,
          lines: short
            ? [{ account: 'ROUNDING', debit: amount, description: memo }, { account: drawer.accountId, credit: amount, description: memo }]
            : [{ account: drawer.accountId, debit: amount, description: memo }, { account: 'ROUNDING', credit: amount, description: memo }],
        });
      }
      await tx.posSession.update({ where: { id: sessionId }, data: { status: 'CLOSED', closedAt: new Date(), closedById: ctx.userId, expectedCash, countedCash: counted, cashVariance: variance, notes: dto.notes ?? undefined } });
    });
    return this.summary(ctx, sessionId);
  }

  // ------------------------------------------------------------------ catalogue

  async categories(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).productCategory.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, parentId: true } });
  }

  /** Receiving accounts a cashier may route a tender to (no balances: that is accounting data). */
  async paymentAccounts(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).bankAccount.findMany({ where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, type: true, isDefault: true } });
  }

  /** Sellable products with their price, tax and (for tracked items) stock at the register's warehouse. `code` = exact barcode/SKU lookup. */
  async catalog(ctx: AuthContext, q: z.infer<typeof catalogQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    let warehouseId: string | undefined;
    if (q.registerId) {
      const reg = await db.posRegister.findUnique({ where: { id: q.registerId }, select: { warehouseId: true } });
      if (!reg) throw notFound('Register');
      warehouseId = reg.warehouseId ?? undefined;
    }
    warehouseId ??= (await db.warehouse.findFirst({ where: { isDefault: true, isActive: true }, select: { id: true } }))?.id;
    const where: Prisma.ProductWhereInput = {
      deletedAt: null, isActive: true, isSellable: true,
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.code ? { OR: [{ barcode: q.code }, { sku: { equals: q.code, mode: 'insensitive' } }] } : {}),
      ...(q.q && !q.code ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }, { barcode: { contains: q.q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.product.findMany({ where, orderBy: { name: 'asc' }, select: { id: true, sku: true, barcode: true, name: true, type: true, unit: true, salePrice: true, taxRateId: true, categoryId: true, trackInventory: true, imageUrl: true }, ...skipTake(q) }),
      db.product.count({ where }),
    ]);
    const taxIds = [...new Set(items.map((p) => p.taxRateId).filter((x): x is string => !!x))];
    const taxes = taxIds.length ? await db.taxRate.findMany({ where: { id: { in: taxIds } }, select: { id: true, name: true, ratePercent: true } }) : [];
    const tracked = items.filter((p) => p.trackInventory).map((p) => p.id);
    const levels = tracked.length && warehouseId ? await db.stockLevel.findMany({ where: { productId: { in: tracked }, warehouseId }, select: { productId: true, quantity: true } }) : [];
    return paged(items.map((p) => ({
      ...p,
      taxPercent: D(taxes.find((t) => t.id === p.taxRateId)?.ratePercent ?? 0).toFixed(4),
      stock: p.trackInventory ? D(levels.find((l) => l.productId === p.id)?.quantity ?? 0).toFixed(4) : null,
    })), total, q);
  }

  // ------------------------------------------------------------------ held (parked) carts
  // Stored as internal Notes on the register (no dedicated table): list / resume (read + delete) / discard.

  async listHolds(ctx: AuthContext, registerId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const notes = await db.note.findMany({ where: { entityType: HOLD_ENTITY, entityId: registerId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const names = await this.userNames(notes.map((n) => n.createdById));
    return notes.map((n) => {
      const parsed = safeJson(n.body) as { label?: string; cart?: unknown } | null;
      return { id: n.id, label: parsed?.label ?? '', createdAt: n.createdAt, createdByName: names.get(n.createdById) ?? null, cart: parsed?.cart ?? null };
    });
  }

  async hold(ctx: AuthContext, dto: z.infer<typeof holdBody>) {
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'Parking a cart needs a signed-in user');
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.posRegister.findUnique({ where: { id: dto.registerId }, select: { id: true } }))) throw notFound('Register');
    if ((await db.note.count({ where: { entityType: HOLD_ENTITY, entityId: dto.registerId } })) >= 50) throw conflict('TOO_MANY_HELD_CARTS', 'This register already has 50 parked carts; resume or discard some first');
    const n = await db.note.create({ data: { entityType: HOLD_ENTITY, entityId: dto.registerId, body: JSON.stringify({ label: dto.label ?? '', cart: dto.cart }), createdById: ctx.userId } as never });
    return { id: n.id, label: dto.label ?? '', createdAt: n.createdAt };
  }

  /** Atomically hands the parked cart back and removes it: two cashiers cannot both resume the same cart. */
  async resumeHold(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const n = await db.note.findFirst({ where: { id, entityType: HOLD_ENTITY } });
    if (!n) throw notFound('Held cart');
    const gone = await db.note.deleteMany({ where: { id, entityType: HOLD_ENTITY } });
    if (gone.count !== 1) throw notFound('Held cart');
    const parsed = safeJson(n.body) as { label?: string; cart?: unknown } | null;
    return { id, label: parsed?.label ?? '', cart: parsed?.cart ?? null };
  }

  async discardHold(ctx: AuthContext, id: string) {
    const gone = await this.prisma.tenant(ctx.orgId).note.deleteMany({ where: { id, entityType: HOLD_ENTITY } });
    if (gone.count !== 1) throw notFound('Held cart');
  }
}

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
