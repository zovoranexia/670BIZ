import { Body, Controller, Delete, Get, HttpCode, Param, Post, Patch, Query, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D } from '../common/money.js';
import { dateString, idParam, pageQuery, paged, skipTake, todayStr, toDate, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertPeriodOpen } from './fiscal.js';
import { asLedgerTx, LedgerService } from './ledger.service.js';
import { ReportsService, toCsv } from './reports.service.js';

const ACCOUNT_SUBTYPES = [
  'CASH', 'BANK', 'ACCOUNTS_RECEIVABLE', 'INVENTORY', 'CURRENT_ASSET', 'FIXED_ASSET', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'ACCOUNTS_PAYABLE', 'CREDIT_CARD',
  'TAX_PAYABLE', 'PAYROLL_LIABILITY', 'CURRENT_LIABILITY', 'LONG_TERM_LIABILITY', 'OWNER_EQUITY', 'RETAINED_EARNINGS', 'SALES', 'OTHER_INCOME', 'COST_OF_GOODS_SOLD',
  'OPERATING_EXPENSE', 'PAYROLL_EXPENSE', 'DEPRECIATION_EXPENSE', 'OTHER_EXPENSE',
] as const;
const accountBody = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(120),
  type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
  subtype: z.enum(ACCOUNT_SUBTYPES).optional(),
  parentId: z.string().min(1).max(40).optional(),
  description: z.string().max(500).optional(),
  // No .default(): Zod 4 .partial() would re-apply it on every PATCH. Applied in the create handler.
  isPostable: z.boolean().optional(),
});
const accountPatch = accountBody.partial().omit({ type: true, code: true, parentId: true }).extend({ isActive: z.boolean().optional(), parentId: z.string().min(1).max(40).nullable().optional() });
const balancesQuery = z.object({ asOf: dateString.default(() => todayStr()) });

const journalBody = z.object({
  date: dateString,
  memo: z.string().trim().max(500).optional(),
  lines: z.array(z.object({
    account: z.string().min(1),
    debit: z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/).optional(),
    credit: z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/).optional(),
    description: z.string().max(300).optional(),
    contactId: z.string().optional(),
  })).min(2).max(200),
});
const reverseBody = z.object({ date: dateString.optional(), reason: z.string().trim().max(300).optional() });
const JOURNAL_SOURCES = ['MANUAL', 'OPENING_BALANCE', 'INVOICE', 'CREDIT_NOTE', 'PAYMENT', 'BILL', 'TRANSACTION', 'TRANSFER', 'POS', 'STOCK', 'PAYROLL', 'EXPENSE_CLAIM', 'ASSET_DEPRECIATION', 'ASSET_DISPOSAL', 'REVERSAL', 'SYSTEM'] as const;
const journalQuery = pageQuery.extend({ from: dateString.optional(), to: dateString.optional(), source: z.enum(JOURNAL_SOURCES).optional() });

const asOfQuery = z.object({ asOf: dateString.default(() => todayStr()), format: z.enum(['json', 'csv']).default('json') });
const rangeFields = { from: dateString, to: dateString, format: z.enum(['json', 'csv']).default('json') };
const orderedRange = { message: '"from" must not be after "to"', path: ['to'] };
const rangeQuery = z.object(rangeFields).refine((q) => q.from <= q.to, orderedRange);
const glQuery = z.object({ ...rangeFields, accountId: z.string().min(1) }).refine((q) => q.from <= q.to, orderedRange);
const stmtQuery = z.object({ ...rangeFields, contactId: z.string().min(1) }).refine((q) => q.from <= q.to, orderedRange);

const bankBody = z.object({
  name: z.string().trim().min(1).max(120),
  type: z.enum(['BANK', 'CASH', 'MOBILE_WALLET', 'CARD']).default('BANK'),
  bankName: z.string().max(120).optional(),
  accountNumber: z.string().max(60).optional(),
  currencyCode: z.string().length(3).toUpperCase().default('USD'),
  openingBalance: z.coerce.string().regex(/^\d{1,15}(\.\d{1,4})?$/).default('0'),
  openingBalanceDate: dateString.optional(),
});
const periodBody = z.object({ name: z.string().trim().min(1).max(60), startDate: dateString, endDate: dateString }).refine((b) => b.endDate >= b.startDate, { message: 'End date must not be before the start date', path: ['endDate'] });
const bankPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  bankName: z.string().max(120).nullable().optional(),
  accountNumber: z.string().max(60).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

@ApiTags('Accounting')
@Controller('accounting')
export class AccountingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly reports: ReportsService,
  ) {}

  // ------------------------------------------------------------ chart of accounts
  @Get('accounts')
  @RequirePermission('account:read')
  accounts(@Ctx() ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).account.findMany({ orderBy: { code: 'asc' } });
  }

  /** Per-account ledger totals as of a date (all accounts incl. headers' own lines). `balance` is in the account's normal-balance direction. */
  @Get('accounts/balances')
  @RequirePermission('account:read')
  @Validate({ query: balancesQuery })
  async accountBalances(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof balancesQuery>) {
    const rows = await this.prisma.$queryRaw<{ id: string; type: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>(Prisma.sql`
      SELECT a."id", a."type"::text AS "type", COALESCE(SUM(l."debit"), 0) AS debit, COALESCE(SUM(l."credit"), 0) AS credit
      FROM "Account" a
      LEFT JOIN "JournalLine" l ON l."accountId" = a."id" AND l."organizationId" = ${ctx.orgId}
      LEFT JOIN "JournalEntry" e ON e."id" = l."entryId" AND e."entryDate" <= ${q.asOf}::date
      WHERE a."organizationId" = ${ctx.orgId} AND (l."id" IS NULL OR e."id" IS NOT NULL)
      GROUP BY a."id", a."type"`);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    return {
      asOf: q.asOf,
      currency: org.baseCurrencyCode,
      items: rows.map((r) => {
        const debit = D(r.debit);
        const credit = D(r.credit);
        const natural = r.type === 'ASSET' || r.type === 'EXPENSE' ? debit.minus(credit) : credit.minus(debit);
        return { id: r.id, debit: debit.toFixed(4), credit: credit.toFixed(4), balance: natural.toFixed(4) };
      }),
    };
  }

  @Post('accounts')
  @RequirePermission('account:create')
  @Validate({ body: accountBody })
  @Audit('account.create', 'Account')
  async create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof accountBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (b.parentId) {
      const parent = await db.account.findUnique({ where: { id: b.parentId }, select: { type: true } });
      if (!parent) throw badRequest('PARENT_NOT_FOUND', 'Parent account does not exist');
      if (parent.type !== b.type) throw unprocessable('PARENT_TYPE_MISMATCH', `A ${b.type.toLowerCase()} account must sit under a parent of the same type`);
    }
    return db.account.create({ data: { code: b.code, name: b.name, type: b.type, subtype: b.subtype, parentId: b.parentId, description: b.description, isPostable: b.isPostable ?? true } as never });
  }

  @Patch('accounts/:id')
  @RequirePermission('account:update')
  @Validate({ params: idParam, body: accountPatch })
  @Audit('account.update', 'Account')
  async update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof accountPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const acc = await db.account.findUnique({ where: { id } });
    if (!acc) throw notFound('Account');
    if (acc.isSystem && b.isActive === false) throw conflict('SYSTEM_ACCOUNT', 'System accounts cannot be deactivated');
    if (acc.systemKey && b.isActive === false) throw conflict('SYSTEM_ACCOUNT', 'Accounts the posting engine relies on cannot be deactivated');
    if (b.isActive === false && acc.isActive) {
      const bank = await db.bankAccount.findFirst({ where: { accountId: id, isActive: true }, select: { name: true } });
      if (bank) throw conflict('ACCOUNT_IN_USE', `Account backs the active bank account "${bank.name}"; deactivate that first`);
    }
    if ((acc.isSystem || acc.systemKey) && b.isPostable === false) throw conflict('SYSTEM_ACCOUNT', 'System accounts must stay postable');
    if (b.isPostable === false && acc.isPostable) {
      const used = await db.journalLine.count({ where: { accountId: id } });
      if (used > 0) throw conflict('ACCOUNT_HAS_ENTRIES', 'An account with ledger entries cannot become a header account');
    }
    if (b.parentId) {
      if (b.parentId === id) throw badRequest('INVALID_PARENT', 'An account cannot be its own parent');
      const parent = await db.account.findUnique({ where: { id: b.parentId }, select: { id: true, type: true, parentId: true } });
      if (!parent) throw badRequest('PARENT_NOT_FOUND', 'Parent account does not exist');
      if (parent.type !== acc.type) throw unprocessable('PARENT_TYPE_MISMATCH', `A ${acc.type.toLowerCase()} account must sit under a parent of the same type`);
      // Walk up from the proposed parent: reaching this account means the move would create a cycle.
      let cursor: string | null = parent.parentId;
      for (let i = 0; cursor && i < 50; i++) {
        if (cursor === id) throw badRequest('INVALID_PARENT', 'That parent would create a cycle in the chart of accounts');
        cursor = (await db.account.findUnique({ where: { id: cursor }, select: { parentId: true } }))?.parentId ?? null;
      }
    }
    return db.account.update({ where: { id }, data: b as never });
  }

  @Delete('accounts/:id')
  @HttpCode(204)
  @RequirePermission('account:delete')
  @Validate({ params: idParam })
  @Audit('account.delete', 'Account')
  async removeAccount(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const acc = await db.account.findUnique({ where: { id }, select: { id: true, isSystem: true, systemKey: true } });
    if (!acc) throw notFound('Account');
    if (acc.isSystem || acc.systemKey) throw conflict('SYSTEM_ACCOUNT', 'System accounts cannot be deleted');
    if ((await db.account.count({ where: { parentId: id } })) > 0) throw conflict('ACCOUNT_HAS_CHILDREN', 'Move or delete the child accounts first');
    if ((await db.journalLine.count({ where: { accountId: id } })) > 0) throw conflict('ACCOUNT_HAS_ENTRIES', 'An account with ledger entries cannot be deleted; deactivate it instead');
    const links = await Promise.all([
      db.bankAccount.count({ where: { accountId: id } }), db.transaction.count({ where: { accountId: id } }), db.transactionCategory.count({ where: { accountId: id } }),
      db.taxRate.count({ where: { accountId: id } }), db.fixedAsset.count({ where: { OR: [{ assetAccountId: id }, { accumulatedDepAccountId: id }, { depreciationExpenseAccountId: id }] } }),
    ]);
    if (links.some((n) => n > 0)) throw conflict('ACCOUNT_IN_USE', 'The account is referenced by bank accounts, categories, tax rates, transactions or fixed assets');
    await db.account.delete({ where: { id } });
  }

  // ------------------------------------------------------------ journal (append-only)
  @Get('journal')
  @RequirePermission('journal_entry:read')
  @Validate({ query: journalQuery })
  async journal(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof journalQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = {
      ...(q.from || q.to ? { entryDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.source ? { sourceType: q.source as never } : {}),
      ...(q.q ? { OR: [{ entryNumber: { contains: q.q, mode: 'insensitive' as const } }, { memo: { contains: q.q, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.journalEntry.findMany({ where, orderBy: [{ entryDate: 'desc' }, { entryNumber: 'desc' }], include: { lines: { orderBy: { lineNumber: 'asc' } }, reversedBy: { select: { id: true, entryNumber: true } } }, ...skipTake(q as PageQuery) }),
      db.journalEntry.count({ where }),
    ]);
    return paged(items, total, q as PageQuery);
  }

  @Get('journal/:id')
  @RequirePermission('journal_entry:read')
  @Validate({ params: idParam })
  async journalEntry(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    const e = await this.prisma.tenant(ctx.orgId).journalEntry.findUnique({ where: { id }, include: { lines: { orderBy: { lineNumber: 'asc' }, include: { account: { select: { code: true, name: true } } } }, reversedBy: { select: { id: true, entryNumber: true } }, reversalOf: { select: { id: true, entryNumber: true } } } });
    if (!e) throw notFound('Journal entry');
    return e;
  }

  @Post('journal')
  @RequirePermission('journal_entry:create')
  @Validate({ body: journalBody })
  @Audit('journal.create', 'JournalEntry')
  create_entry(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof journalBody>) {
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await assertPeriodOpen(tx, ctx.orgId, toDate(b.date));
      // Nested line writes are not tenant-scoped: a contact id of another organization would otherwise be linked.
      const contactIds = [...new Set(b.lines.map((l) => l.contactId).filter((c): c is string => !!c))];
      if (contactIds.length && (await tx.contact.count({ where: { id: { in: contactIds }, deletedAt: null } })) !== contactIds.length) throw badRequest('CONTACT_NOT_FOUND', 'Contact not found');
      return this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: toDate(b.date), memo: b.memo, sourceType: 'MANUAL', createdById: ctx.userId, lines: b.lines });
    });
  }

  /**
   * Corrections of entries that belong to a business document (invoice, payment, transaction, payroll...) must go
   * through that document's own void/refund flow, otherwise the document and the ledger drift apart. Only manual
   * and system entries are reversible from the journal itself.
   */
  @Post('journal/:id/reverse')
  @RequirePermission('journal_entry:reverse')
  @Validate({ params: idParam, body: reverseBody })
  @Audit('journal.reverse', 'JournalEntry')
  reverse(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof reverseBody>) {
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const date = toDate(b.date ?? todayStr());
      const original = await tx.journalEntry.findUnique({ where: { id }, select: { sourceType: true } });
      if (!original) throw notFound('Journal entry');
      if (original.sourceType !== 'MANUAL' && original.sourceType !== 'SYSTEM' && original.sourceType !== 'REVERSAL') {
        throw conflict('ENTRY_OWNED_BY_DOCUMENT', 'This entry was posted by a business document. Void or refund that document instead of reversing the entry.', { source: original.sourceType });
      }
      await assertPeriodOpen(tx, ctx.orgId, date);
      return this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: id, date, reason: b.reason, createdById: ctx.userId });
    });
  }

  // ------------------------------------------------------------ bank / cash accounts
  @Get('bank-accounts')
  @RequirePermission('bank_account:read')
  async banks(@Ctx() ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const banks = await db.bankAccount.findMany({ include: { account: { select: { code: true, name: true } } }, orderBy: { name: 'asc' } });
    // Live balance straight from the ledger (debit - credit of the backing account).
    const sums = await db.journalLine.groupBy({ by: ['accountId'], where: { accountId: { in: banks.map((b) => b.accountId) } }, _sum: { debit: true, credit: true } });
    return banks.map((b) => {
      const x = sums.find((r) => r.accountId === b.accountId);
      return { ...b, balance: D(x?._sum.debit ?? 0).minus(x?._sum.credit ?? 0).toFixed(4) };
    });
  }

  @Post('bank-accounts')
  @RequirePermission('bank_account:create')
  @Validate({ body: bankBody })
  @Audit('bank_account.create', 'BankAccount')
  createBank(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof bankBody>) {
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const opening = D(b.openingBalance);
      const openingDate = toDate(b.openingBalanceDate ?? todayStr());
      if (opening.gt(0)) {
        // Ledger amounts are base-currency only: an opening balance in another currency would be booked at face value.
        const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
        if (b.currencyCode.toUpperCase() !== org.baseCurrencyCode) throw unprocessable('FX_NOT_ENABLED', `Opening balances are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
        await assertPeriodOpen(tx, ctx.orgId, openingDate);
      }
      const parent = await tx.account.findFirst({ where: { code: '1000' }, select: { id: true } });
      const last = await tx.account.findMany({ where: { type: 'ASSET', subtype: { in: ['CASH', 'BANK'] } }, select: { code: true }, orderBy: { code: 'desc' }, take: 1 });
      const taken = new Set((await tx.account.findMany({ select: { code: true } })).map((a) => a.code));
      let next = (Number(last[0]?.code ?? '1020') || 1020) + 1;
      while (taken.has(String(next))) next++;
      const account = await tx.account.create({ data: { code: String(next), name: b.name, type: 'ASSET', subtype: b.type === 'CASH' ? 'CASH' : 'BANK', parentId: parent?.id, currencyCode: b.currencyCode } as never });
      const bank = await tx.bankAccount.create({ data: { accountId: account.id, name: b.name, type: b.type, bankName: b.bankName, accountNumber: b.accountNumber, currencyCode: b.currencyCode, openingBalance: b.openingBalance, openingBalanceDate: b.openingBalanceDate ? toDate(b.openingBalanceDate) : undefined } as never });
      if (opening.gt(0)) {
        await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: openingDate, memo: `Opening balance: ${b.name}`, sourceType: 'OPENING_BALANCE', sourceId: bank.id, postingKey: `OPENING:${bank.id}`, createdById: ctx.userId,
          lines: [{ account: account.id, debit: b.openingBalance }, { account: 'OPENING_BALANCE_EQUITY', credit: b.openingBalance }] });
      }
      return bank;
    });
  }

  /** One bank/cash account: live ledger balance plus its most recent ledger lines. */
  @Get('bank-accounts/:id')
  @RequirePermission('bank_account:read')
  @Validate({ params: idParam })
  async bank(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const bank = await db.bankAccount.findUnique({ where: { id }, include: { account: { select: { id: true, code: true, name: true } } } });
    if (!bank) throw notFound('Bank account');
    const [sum, lines] = await Promise.all([
      db.journalLine.aggregate({ where: { accountId: bank.accountId }, _sum: { debit: true, credit: true }, _count: true }),
      db.journalLine.findMany({
        where: { accountId: bank.accountId }, orderBy: [{ entry: { entryDate: 'desc' } }, { entry: { entryNumber: 'desc' } }, { lineNumber: 'desc' }], take: 25,
        select: { id: true, debit: true, credit: true, description: true, entry: { select: { id: true, entryNumber: true, entryDate: true, memo: true, sourceType: true } } },
      }),
    ]);
    return {
      ...bank,
      balance: D(sum._sum.debit ?? 0).minus(sum._sum.credit ?? 0).toFixed(4),
      lineCount: sum._count,
      recentLines: lines.map((l) => ({ id: l.id, entryId: l.entry.id, entryNumber: l.entry.entryNumber, date: l.entry.entryDate.toISOString().slice(0, 10), source: l.entry.sourceType, memo: l.description ?? l.entry.memo, debit: D(l.debit).toFixed(4), credit: D(l.credit).toFixed(4) })),
    };
  }

  @Patch('bank-accounts/:id')
  @RequirePermission('bank_account:update')
  @Validate({ params: idParam, body: bankPatch })
  @Audit('bank_account.update', 'BankAccount')
  updateBank(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof bankPatch>) {
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const bank = await tx.bankAccount.findUnique({ where: { id } });
      if (!bank) throw notFound('Bank account');
      const updated = await tx.bankAccount.update({ where: { id }, data: b });
      // The ledger account mirrors the bank name and availability so postings stay consistent.
      if (b.name !== undefined || b.isActive !== undefined) await tx.account.update({ where: { id: bank.accountId }, data: { ...(b.name !== undefined ? { name: b.name } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) } });
      return updated;
    });
  }

  // ------------------------------------------------------------ fiscal periods
  @Get('fiscal-periods')
  @RequirePermission('fiscal_period:read')
  periods(@Ctx() ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).fiscalPeriod.findMany({ orderBy: { startDate: 'desc' } });
  }

  @Post('fiscal-periods')
  @RequirePermission('fiscal_period:close')
  @Validate({ body: periodBody })
  @Audit('fiscal_period.create', 'FiscalPeriod')
  async createPeriod(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof periodBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const overlap = await db.fiscalPeriod.findFirst({ where: { startDate: { lte: toDate(b.endDate) }, endDate: { gte: toDate(b.startDate) } }, select: { name: true } });
    if (overlap) throw conflict('PERIOD_OVERLAP', `The dates overlap the existing period "${overlap.name}"`);
    return db.fiscalPeriod.create({ data: { name: b.name, startDate: toDate(b.startDate), endDate: toDate(b.endDate) } as never });
  }

  @Post('fiscal-periods/:id/close')
  @RequirePermission('fiscal_period:close')
  @Validate({ params: idParam })
  @Audit('fiscal_period.close', 'FiscalPeriod')
  async closePeriod(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.fiscalPeriod.findUnique({ where: { id } });
    if (!p) throw notFound('Fiscal period');
    if (p.status !== 'OPEN') throw conflict('PERIOD_ALREADY_CLOSED', 'This fiscal period is already closed');
    return db.fiscalPeriod.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date(), closedById: ctx.userId } });
  }

  // ------------------------------------------------------------ reports (JSON or ?format=csv)
  @Get('reports/trial-balance')
  @RequirePermission('report:read')
  @Validate({ query: asOfQuery })
  async trialBalance(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof asOfQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.trialBalance(ctx.orgId, q.asOf);
    return q.format === 'csv' ? this.csv(res, `trial-balance-${q.asOf}.csv`, toCsv(['Code', 'Account', 'Type', 'Debit', 'Credit'], r.lines.map((l) => [l.code, l.name, l.type, l.debit, l.credit]))) : r;
  }

  @Get('reports/profit-and-loss')
  @RequirePermission('report:read')
  @Validate({ query: rangeQuery })
  async pnl(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof rangeQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.profitAndLoss(ctx.orgId, q.from, q.to);
    return q.format === 'csv'
      ? this.csv(res, `profit-and-loss-${q.from}_${q.to}.csv`, toCsv(['Section', 'Code', 'Account', 'Amount'], [...r.revenue.lines.map((l) => ['Revenue', l.code, l.name, l.amount]), ...r.expenses.lines.map((l) => ['Expense', l.code, l.name, l.amount]), ['Net income', '', '', r.netIncome]]))
      : r;
  }

  @Get('reports/balance-sheet')
  @RequirePermission('report:read')
  @Validate({ query: asOfQuery })
  async balanceSheet(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof asOfQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.balanceSheet(ctx.orgId, q.asOf);
    return q.format === 'csv'
      ? this.csv(res, `balance-sheet-${q.asOf}.csv`, toCsv(['Section', 'Code', 'Account', 'Amount'], [...r.assets.lines.map((l) => ['Assets', l.code, l.name, l.amount]), ...r.liabilities.lines.map((l) => ['Liabilities', l.code, l.name, l.amount]), ...r.equity.lines.map((l) => ['Equity', l.code, l.name, l.amount]), ['Equity', '', 'Current earnings', r.equity.currentEarnings]]))
      : r;
  }

  @Get('reports/cash-flow')
  @RequirePermission('report:read')
  @Validate({ query: rangeQuery })
  async cashFlow(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof rangeQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.cashFlow(ctx.orgId, q.from, q.to);
    return q.format === 'csv' ? this.csv(res, `cash-flow-${q.from}_${q.to}.csv`, toCsv(['Direction', 'Source', 'Amount'], [...r.inflows.map((m) => ['In', m.source, m.amount]), ...r.outflows.map((m) => ['Out', m.source, m.amount])])) : r;
  }

  @Get('reports/general-ledger')
  @RequirePermission('report:read')
  @Validate({ query: glQuery })
  async gl(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof glQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.generalLedger(ctx.orgId, q.accountId, q.from, q.to);
    return q.format === 'csv' ? this.csv(res, `general-ledger-${r.account.code}.csv`, toCsv(['Date', 'Entry', 'Source', 'Description', 'Debit', 'Credit', 'Balance'], r.lines.map((l) => [l.date, l.entryNumber, l.source, l.description ?? l.memo, l.debit, l.credit, l.balance]))) : r;
  }

  @Get('reports/statement')
  @RequirePermission('report:read')
  @Validate({ query: stmtQuery })
  async statement(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof stmtQuery>, @Res({ passthrough: true }) res: Response) {
    const r = await this.reports.contactStatement(ctx.orgId, q.contactId, q.from, q.to);
    return q.format === 'csv' ? this.csv(res, `statement-${q.contactId}.csv`, toCsv(['Date', 'Entry', 'Source', 'Memo', 'Debit', 'Credit', 'Balance'], r.lines.map((l) => [l.date, l.entryNumber, l.source, l.memo, l.debit, l.credit, l.balance]))) : r;
  }

  private csv(res: Response, filename: string, body: string) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // Account codes are free text: keep the header value to safe characters (quotes, CR/LF and non-Latin-1 would break or throw).
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    return body;
  }
}

