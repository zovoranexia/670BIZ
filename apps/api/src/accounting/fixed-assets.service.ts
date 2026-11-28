import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, DomainError, notFound, unprocessable } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { PrismaService, type TenantDb } from '../prisma/prisma.service.js';
import { buildSchedule, scheduleRowFor, termsOf } from './depreciation.js';
import { assertPeriodOpen, monthBounds } from './fiscal.js';
import { asLedgerTx, LedgerService, type PostLine } from './ledger.service.js';
import { advisoryLock, lockRow } from './locks.js';
import { fix4, POST_TX } from './money4.js';
import type { AssetCreate, AssetDispose } from './ops.schemas.js';

type AssetRow = Prisma.FixedAssetGetPayload<object>;
type AccountDb = Pick<TenantDb, 'account'>;

const view = (a: AssetRow) => {
  const cost = D(a.purchaseCost);
  const accumulated = D(a.accumulatedDepreciation);
  return {
    ...fix4(a, ['purchaseCost', 'salvageValue', 'accumulatedDepreciation', 'disposalAmount']),
    depreciableBase: cost.minus(a.salvageValue).toFixed(4),
    bookValue: cost.minus(accumulated).toFixed(4),
  };
};

export interface DepreciationResult {
  assetId: string;
  assetNumber: string;
  name: string;
  status: 'POSTED' | 'SKIPPED' | 'FAILED';
  /** Why it was skipped/failed (machine code). */
  reason?: string;
  amount: string;
  journalEntryId?: string;
}

@Injectable()
export class FixedAssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
  ) {}

  // ------------------------------------------------------------------ read

  async list(ctx: AuthContext, q: { page: number; pageSize: number; q?: string; status?: string; category?: string }) {
    const and: Prisma.FixedAssetWhereInput[] = [];
    if (q.status) and.push({ status: q.status as never });
    if (q.category) and.push({ category: q.category });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { assetNumber: contains }, { serialNumber: contains }, { location: contains }, { category: contains }] });
    }
    const where: Prisma.FixedAssetWhereInput = and.length ? { AND: and } : {};
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total, totals] = await Promise.all([
      db.fixedAsset.findMany({ where, orderBy: [{ purchaseDate: 'desc' }, { assetNumber: 'desc' }], ...skipTake(q as never) }),
      db.fixedAsset.count({ where }),
      db.fixedAsset.aggregate({ where: { AND: [where, { status: { not: 'DISPOSED' } }] }, _sum: { purchaseCost: true, accumulatedDepreciation: true } }),
    ]);
    const cost = D(totals._sum.purchaseCost ?? 0);
    const acc = D(totals._sum.accumulatedDepreciation ?? 0);
    return { ...paged(items.map(view), total, q as never), totals: { cost: cost.toFixed(4), accumulatedDepreciation: acc.toFixed(4), bookValue: cost.minus(acc).toFixed(4) } };
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const a = await db.fixedAsset.findUnique({ where: { id }, include: { depreciation: { orderBy: { periodDate: 'asc' } } } });
    if (!a) throw notFound('Fixed asset');
    const accounts = await db.account.findMany({ where: { id: { in: [a.assetAccountId, a.accumulatedDepAccountId, a.depreciationExpenseAccountId] } }, select: { id: true, code: true, name: true } });
    const acc = (x: string) => accounts.find((r) => r.id === x) ?? null;
    const entryIds = a.depreciation.map((d) => d.journalEntryId).filter((x): x is string => !!x);
    const entries = entryIds.length ? await db.journalEntry.findMany({ where: { id: { in: entryIds } }, select: { id: true, entryNumber: true } }) : [];
    const posted = new Map(a.depreciation.map((d) => [d.periodDate.toISOString().slice(0, 7), d]));
    const schedule = buildSchedule(termsOf(a)).map((r) => {
      const p = posted.get(r.period);
      return {
        n: r.n, period: r.period, periodDate: r.periodDate, amount: r.amount.toFixed(4), accumulated: r.accumulated.toFixed(4), bookValue: r.bookValue.toFixed(4),
        posted: !!p, postedAmount: p ? D(p.amount).toFixed(4) : null, journalEntry: p?.journalEntryId ? (entries.find((e) => e.id === p.journalEntryId) ?? null) : null,
      };
    });
    const { depreciation, ...rest } = a;
    void depreciation;
    return { ...view(rest), accounts: { asset: acc(a.assetAccountId), accumulated: acc(a.accumulatedDepAccountId), expense: acc(a.depreciationExpenseAccountId) }, schedule };
  }

  // ------------------------------------------------------------------ register

  private async assetAccount(db: AccountDb, id: string | undefined, systemKey: 'ACCUMULATED_DEPRECIATION' | 'DEPRECIATION_EXPENSE' | null, type: 'ASSET' | 'EXPENSE', label: string): Promise<string> {
    const acc = id ? await db.account.findUnique({ where: { id }, select: { id: true, type: true, isActive: true, isPostable: true } }) : systemKey ? await db.account.findFirst({ where: { systemKey }, select: { id: true, type: true, isActive: true, isPostable: true } }) : null;
    if (!acc) throw badRequest('ACCOUNT_NOT_FOUND', `${label} account not found`);
    if (acc.type !== type) throw unprocessable('ACCOUNT_TYPE_MISMATCH', `${label} must be an ${type.toLowerCase()} account`);
    if (!acc.isActive || !acc.isPostable) throw unprocessable('ACCOUNT_NOT_POSTABLE', `${label} account cannot be posted to`);
    return acc.id;
  }
  async create(ctx: AuthContext, dto: AssetCreate) {
    const cost = r4(dto.purchaseCost);
    const salvage = r4(dto.salvageValue ?? 0);
    if (salvage.gte(cost)) throw unprocessable('INVALID_SALVAGE', 'Salvage value must be lower than the purchase cost');
    const date = toDate(dto.purchaseDate);

    const out = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const postingKey = dto.idempotencyKey ? `FA:${dto.idempotencyKey}` : undefined;
      if (postingKey) {
        // With a payment the key is recorded on the acquisition entry, so a replay returns the same asset.
        await advisoryLock(tx, `${ctx.orgId}:${postingKey}`);
        const prior = await tx.journalEntry.findFirst({ where: { postingKey }, select: { sourceId: true } });
        if (prior?.sourceId) return { id: prior.sourceId, replayed: true };
      }
      // Double-submit guard for registrations without a payment entry: an identical asset created moments ago is a duplicate.
      await advisoryLock(tx, `${ctx.orgId}:fa-create:${dto.name.toLowerCase()}`);
      const dupe = await tx.fixedAsset.findFirst({ where: { name: dto.name, purchaseDate: date, purchaseCost: cost, createdAt: { gte: new Date(Date.now() - 30_000) } }, select: { id: true } });
      if (dupe) throw conflict('DUPLICATE_ASSET', 'An identical asset was registered a moment ago. Open it from the list instead of registering it twice.');
      const assetAccountId = await this.assetAccount(tx as unknown as AccountDb, dto.assetAccountId, null, 'ASSET', 'Asset');
      const accumulatedId = await this.assetAccount(tx as unknown as AccountDb, dto.accumulatedDepAccountId, 'ACCUMULATED_DEPRECIATION', 'ASSET', 'Accumulated depreciation');
      const expenseId = await this.assetAccount(tx as unknown as AccountDb, dto.depreciationExpenseAccountId, 'DEPRECIATION_EXPENSE', 'EXPENSE', 'Depreciation expense');
      if (assetAccountId === accumulatedId) throw badRequest('INVALID_ACCOUNT', 'The asset account and the accumulated depreciation account must differ');
      if (dto.supplierId && !(await tx.contact.findFirst({ where: { id: dto.supplierId, deletedAt: null }, select: { id: true } }))) throw badRequest('CONTACT_NOT_FOUND', 'Supplier not found');
      let bank: { accountId: string; isActive: boolean; currencyCode: string } | null = null;
      if (dto.payFromBankAccountId) {
        bank = await tx.bankAccount.findUnique({ where: { id: dto.payFromBankAccountId }, select: { accountId: true, isActive: true, currencyCode: true } });
        if (!bank) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank or cash account not found');
        if (!bank.isActive) throw unprocessable('BANK_ACCOUNT_INACTIVE', 'This bank account is inactive');
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
        if (bank.currencyCode !== org.baseCurrencyCode) throw unprocessable('FX_NOT_ENABLED', `Postings are made in the base currency (${org.baseCurrencyCode})`);
        await assertPeriodOpen(tx, ctx.orgId, date);
      }

      const assetNumber = await this.numbering.next(tx, ctx.orgId, 'FIXED_ASSET', date);
      const asset = await tx.fixedAsset.create({
        data: {
          assetNumber, name: dto.name, category: dto.category, serialNumber: dto.serialNumber, location: dto.location, purchaseDate: date, purchaseCost: cost, salvageValue: salvage,
          usefulLifeMonths: dto.usefulLifeMonths, depreciationMethod: dto.depreciationMethod ?? 'STRAIGHT_LINE', assetAccountId, accumulatedDepAccountId: accumulatedId, depreciationExpenseAccountId: expenseId,
          supplierId: dto.supplierId, notes: dto.notes,
        } as never,
        select: { id: true },
      });
      if (bank) {
        await this.ledger.post(asLedgerTx(tx), {
          organizationId: ctx.orgId, date, memo: `Purchase of ${dto.name} (${assetNumber})`, sourceType: 'TRANSACTION', sourceId: asset.id, postingKey: postingKey ?? `ASSET_ACQ:${asset.id}`, createdById: ctx.userId,
          lines: [{ account: assetAccountId, debit: cost, description: dto.name }, { account: bank.accountId, credit: cost, description: dto.name }],
        });
      }
      return { id: asset.id, replayed: false };
    }, POST_TX);
    return { ...(await this.get(ctx, out.id)), replayed: out.replayed };
  }

  async update(ctx: AuthContext, id: string, dto: Record<string, unknown>) {
    const db = this.prisma.tenant(ctx.orgId);
    const a = await db.fixedAsset.findUnique({ where: { id }, include: { _count: { select: { depreciation: true } } } });
    if (!a) throw notFound('Fixed asset');
    const financial = ['purchaseDate', 'purchaseCost', 'salvageValue', 'usefulLifeMonths', 'depreciationMethod'].filter((k) => dto[k] !== undefined);
    if (financial.length) {
      if (a.status === 'DISPOSED') throw conflict('ASSET_DISPOSED', 'A disposed asset cannot be changed');
      if (a._count.depreciation > 0) throw conflict('ASSET_HAS_DEPRECIATION', 'Depreciation terms cannot change once depreciation has been posted');
      // The acquisition entry carries either `ASSET_ACQ:<id>` or, when the request had an idempotency key, `FA:<key>`; its sourceId is the asset in both cases.
      const acquired = await db.journalEntry.findFirst({ where: { sourceType: 'TRANSACTION', sourceId: id }, select: { id: true } });
      if (acquired && (dto.purchaseCost !== undefined || dto.purchaseDate !== undefined)) throw conflict('ASSET_COST_POSTED', 'The purchase cost and date were posted to the ledger and cannot change');
      const cost = r4(String(dto.purchaseCost ?? a.purchaseCost));
      const salvage = r4(String(dto.salvageValue ?? a.salvageValue));
      if (salvage.gte(cost)) throw unprocessable('INVALID_SALVAGE', 'Salvage value must be lower than the purchase cost');
    }
    const data: Record<string, unknown> = { ...dto };
    if (dto.purchaseDate) data.purchaseDate = toDate(dto.purchaseDate as string);
    await db.fixedAsset.update({ where: { id }, data: data as never });
    return this.get(ctx, id);
  }

  /** Remove an asset that never depreciated; the acquisition entry (if we posted one) is reversed. */
  async remove(ctx: AuthContext, id: string) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      if (!(await lockRow(tx, 'FixedAsset', id, ctx.orgId))) throw notFound('Fixed asset');
      const a = await tx.fixedAsset.findUniqueOrThrow({ where: { id }, include: { _count: { select: { depreciation: true } } } });
      if (a.status === 'DISPOSED') throw conflict('ASSET_DISPOSED', 'A disposed asset is part of the ledger history and cannot be deleted');
      if (a._count.depreciation > 0) throw conflict('ASSET_HAS_DEPRECIATION', 'An asset with posted depreciation cannot be deleted; dispose of it instead');
      const acq = await tx.journalEntry.findFirst({ where: { sourceType: 'TRANSACTION', sourceId: id }, select: { id: true } });
      if (acq) {
        const date = toDate(todayStr());
        await assertPeriodOpen(tx, ctx.orgId, date);
        await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: acq.id, date, reason: `Fixed asset ${a.assetNumber} deleted`, createdById: ctx.userId });
      }
      await tx.fixedAsset.delete({ where: { id } });
    });
  }

  // ------------------------------------------------------------------ depreciation

  /** What a run for `period` (YYYY-MM) would do, per active asset. */
  async preview(ctx: AuthContext, period: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const { start, end } = monthBounds(period);
    const assets = await db.fixedAsset.findMany({ where: { status: { in: ['ACTIVE', 'FULLY_DEPRECIATED'] } }, orderBy: { assetNumber: 'asc' }, include: { depreciation: { where: { periodDate: { gte: toDate(start), lte: toDate(end) } }, select: { amount: true } } } });
    const items = assets.map((a) => {
      const row = scheduleRowFor(termsOf(a), period);
      const done = a.depreciation[0];
      const status = done ? 'POSTED' : !row ? (period < a.purchaseDate.toISOString().slice(0, 7) ? 'NOT_STARTED' : 'COMPLETE') : a.status === 'ACTIVE' ? 'DUE' : 'COMPLETE';
      return { assetId: a.id, assetNumber: a.assetNumber, name: a.name, status, amount: (done ? D(done.amount) : (row?.amount ?? ZERO)).toFixed(4) };
    });
    const due = items.filter((i) => i.status === 'DUE');
    return { period, items, dueCount: due.length, dueTotal: due.reduce<Dec>((s, i) => s.plus(i.amount), ZERO).toFixed(4) };
  }

  /**
   * Monthly run: for every active asset post Dr depreciation expense / Cr accumulated depreciation
   * for the schedule row of `period`. Idempotent per asset + period (posting key + existing-row check
   * under a row lock), so re-running or running concurrently never double-posts.
   */
  async run(ctx: AuthContext, period: string) {
    const today = todayStr();
    if (period > today.slice(0, 7)) throw unprocessable('PERIOD_IN_FUTURE', 'Depreciation cannot be run for a future month');
    const { end } = monthBounds(period);
    const postDate = end <= today ? end : today;
    await assertPeriodOpen(this.prisma.tenant(ctx.orgId), ctx.orgId, toDate(postDate));

    const assets = await this.prisma.tenant(ctx.orgId).fixedAsset.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, orderBy: { assetNumber: 'asc' } });
    const results: DepreciationResult[] = [];
    for (const { id } of assets) {
      try {
        results.push(await this.depreciateOne(ctx, id, period, postDate));
      } catch (e) {
        const code = e instanceof DomainError ? e.code : 'ERROR';
        const a = await this.prisma.tenant(ctx.orgId).fixedAsset.findUnique({ where: { id }, select: { assetNumber: true, name: true } });
        results.push({ assetId: id, assetNumber: a?.assetNumber ?? '', name: a?.name ?? '', status: 'FAILED', reason: code, amount: '0.0000' });
      }
    }
    const posted = results.filter((r) => r.status === 'POSTED');
    return {
      period, postDate,
      posted: posted.length, skipped: results.filter((r) => r.status === 'SKIPPED').length, failed: results.filter((r) => r.status === 'FAILED').length,
      totalAmount: posted.reduce<Dec>((s, r) => s.plus(r.amount), ZERO).toFixed(4),
      results,
    };
  }

  private async depreciateOne(ctx: AuthContext, id: string, period: string, postDate: string): Promise<DepreciationResult> {
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await lockRow(tx, 'FixedAsset', id, ctx.orgId);
      const a = await tx.fixedAsset.findUniqueOrThrow({ where: { id } });
      const base = { assetId: a.id, assetNumber: a.assetNumber, name: a.name };
      const skip = (reason: string): DepreciationResult => ({ ...base, status: 'SKIPPED', reason, amount: '0.0000' });
      if (a.status !== 'ACTIVE') return skip(a.status);
      const { start, end } = monthBounds(period);
      if (await tx.fixedAssetDepreciation.findFirst({ where: { assetId: id, periodDate: { gte: toDate(start), lte: toDate(end) } }, select: { id: true } })) return skip('ALREADY_POSTED');
      const row = scheduleRowFor(termsOf(a), period);
      if (!row) return skip(period < a.purchaseDate.toISOString().slice(0, 7) ? 'NOT_STARTED' : 'COMPLETE');
      if (row.amount.isZero()) return skip('ZERO_AMOUNT');

      const je = await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId, date: toDate(postDate), memo: `Depreciation ${period}: ${a.name} (${a.assetNumber})`, sourceType: 'ASSET_DEPRECIATION', sourceId: a.id, postingKey: `ASSET_DEP:${a.id}:${period}`, createdById: ctx.userId,
        lines: [{ account: a.depreciationExpenseAccountId, debit: row.amount, description: a.name }, { account: a.accumulatedDepAccountId, credit: row.amount, description: a.name }],
      });
      await tx.fixedAssetDepreciation.create({ data: { organizationId: ctx.orgId, assetId: a.id, periodDate: toDate(end), amount: row.amount, journalEntryId: je.id } });
      const accumulated = D(a.accumulatedDepreciation).plus(row.amount);
      const done = accumulated.gte(D(a.purchaseCost).minus(a.salvageValue));
      await tx.fixedAsset.update({ where: { id }, data: { accumulatedDepreciation: accumulated, ...(done ? { status: 'FULLY_DEPRECIATED' } : {}) } });
      return { ...base, status: 'POSTED', amount: row.amount.toFixed(4), journalEntryId: je.id };
    });
  }

  // ------------------------------------------------------------------ disposal

  /**
   * Dispose of / retire an asset:
   *   Dr bank (proceeds)  Dr accumulated depreciation  Cr asset (cost)  and the difference to gain (Cr) or loss (Dr).
   * Gain/loss = proceeds - (cost - accumulated depreciation). Depreciation up to the disposal month should be
   * posted first; whatever is recorded at the time of disposal is what gets cleared.
   */
  async dispose(ctx: AuthContext, id: string, dto: AssetDispose) {
    const proceeds = r4(dto.proceeds ?? 0);
    const date = toDate(dto.date);
    if (proceeds.gt(0) && !dto.bankAccountId) throw badRequest('BANK_ACCOUNT_REQUIRED', 'Choose the account that receives the sale proceeds');

    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      if (!(await lockRow(tx, 'FixedAsset', id, ctx.orgId))) throw notFound('Fixed asset');
      const a = await tx.fixedAsset.findUniqueOrThrow({ where: { id } });
      if (a.status === 'DISPOSED') throw conflict('ASSET_DISPOSED', 'This asset has already been disposed of');
      if (date < a.purchaseDate) throw badRequest('INVALID_DATE', 'The disposal date cannot be before the purchase date');
      await assertPeriodOpen(tx, ctx.orgId, date);

      const cost = D(a.purchaseCost);
      const accumulated = D(a.accumulatedDepreciation);
      const gainLoss = proceeds.plus(accumulated).minus(cost); // > 0 gain, < 0 loss

      const lines: PostLine[] = [];
      if (proceeds.gt(0)) {
        const bank = await tx.bankAccount.findUnique({ where: { id: dto.bankAccountId! }, select: { accountId: true, isActive: true, currencyCode: true } });
        if (!bank) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank or cash account not found');
        if (!bank.isActive) throw unprocessable('BANK_ACCOUNT_INACTIVE', 'This bank account is inactive');
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
        if (bank.currencyCode !== org.baseCurrencyCode) throw unprocessable('FX_NOT_ENABLED', `Postings are made in the base currency (${org.baseCurrencyCode})`);
        lines.push({ account: bank.accountId, debit: proceeds, description: `Sale of ${a.name}` });
      }
      if (accumulated.gt(0)) lines.push({ account: a.accumulatedDepAccountId, debit: accumulated, description: `Clear depreciation: ${a.name}` });
      lines.push({ account: a.assetAccountId, credit: cost, description: `Derecognise ${a.name}` });
      if (!gainLoss.isZero()) {
        let account = gainLoss.isPositive() ? 'UNCATEGORIZED_INCOME' : 'UNCATEGORIZED_EXPENSE';
        if (dto.gainLossAccountId) {
          const acc = await tx.account.findUnique({ where: { id: dto.gainLossAccountId }, select: { id: true, type: true } });
          if (!acc) throw badRequest('ACCOUNT_NOT_FOUND', 'Gain/loss account not found');
          if (acc.type !== 'REVENUE' && acc.type !== 'EXPENSE') throw unprocessable('ACCOUNT_TYPE_MISMATCH', 'The gain or loss must be booked to a revenue or expense account');
          account = acc.id;
        }
        lines.push(gainLoss.isPositive() ? { account, credit: gainLoss, description: `Gain on disposal: ${a.name}` } : { account, debit: gainLoss.abs(), description: `Loss on disposal: ${a.name}` });
      }
      await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId, date, memo: `Disposal of ${a.name} (${a.assetNumber})${dto.reason ? `: ${dto.reason}` : ''}`, sourceType: 'ASSET_DISPOSAL', sourceId: a.id, postingKey: `ASSET_DISP:${a.id}`, createdById: ctx.userId, lines,
      });
      await tx.fixedAsset.update({ where: { id }, data: { status: 'DISPOSED', disposedAt: date, disposalAmount: proceeds } });
    });
    return this.get(ctx, id);
  }
}
