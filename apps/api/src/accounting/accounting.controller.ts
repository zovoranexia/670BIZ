import { Body, Controller, Get, Param, Post, Patch, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { conflict, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { dateString, idParam, pageQuery, paged, skipTake, todayStr, toDate, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { asLedgerTx, LedgerService } from './ledger.service.js';
import { ReportsService, toCsv } from './reports.service.js';

const accountBody = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(120),
  type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
  subtype: z.string().optional(),
  parentId: z.string().optional(),
  description: z.string().max(500).optional(),
  // No .default(): Zod 4 .partial() would re-apply it on every PATCH. Applied in the create handler.
  isPostable: z.boolean().optional(),
});
const accountPatch = accountBody.partial().omit({ type: true, code: true }).extend({ isActive: z.boolean().optional() });

const journalBody = z.object({
  date: dateString,
  memo: z.string().trim().max(500).optional(),
  lines: z.array(z.object({
    account: z.string().min(1),
    debit: z.coerce.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
    credit: z.coerce.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
    description: z.string().max(300).optional(),
    contactId: z.string().optional(),
  })).min(2).max(200),
});
const reverseBody = z.object({ date: dateString.optional(), reason: z.string().trim().max(300).optional() });
const journalQuery = pageQuery.extend({ from: dateString.optional(), to: dateString.optional(), source: z.string().optional() });

const asOfQuery = z.object({ asOf: dateString.default(() => todayStr()), format: z.enum(['json', 'csv']).default('json') });
const rangeQuery = z.object({ from: dateString, to: dateString, format: z.enum(['json', 'csv']).default('json') });
const glQuery = rangeQuery.extend({ accountId: z.string().min(1) });
const stmtQuery = rangeQuery.extend({ contactId: z.string().min(1) });

const bankBody = z.object({
  name: z.string().trim().min(1).max(120),
  type: z.enum(['BANK', 'CASH', 'MOBILE_WALLET', 'CARD']).default('BANK'),
  bankName: z.string().max(120).optional(),
  accountNumber: z.string().max(60).optional(),
  currencyCode: z.string().length(3).default('USD'),
  openingBalance: z.coerce.string().regex(/^\d+(\.\d{1,4})?$/).default('0'),
  openingBalanceDate: dateString.optional(),
});
const periodBody = z.object({ name: z.string().trim().min(1).max(60), startDate: dateString, endDate: dateString });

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

  @Post('accounts')
  @RequirePermission('account:create')
  @Validate({ body: accountBody })
  @Audit('account.create', 'Account')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof accountBody>) {
    return this.prisma.tenant(ctx.orgId).account.create({ data: { code: b.code, name: b.name, type: b.type, subtype: b.subtype as never, parentId: b.parentId, description: b.description, isPostable: b.isPostable ?? true } as never });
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
    return db.account.update({ where: { id }, data: b as never });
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
    const e = await this.prisma.tenant(ctx.orgId).journalEntry.findUnique({ where: { id }, include: { lines: { orderBy: { lineNumber: 'asc' }, include: { account: { select: { code: true, name: true } } } }, reversedBy: { select: { id: true, entryNumber: true } } } });
    if (!e) throw notFound('Journal entry');
    return e;
  }

  @Post('journal')
  @RequirePermission('journal_entry:create')
  @Validate({ body: journalBody })
  @Audit('journal.create', 'JournalEntry')
  create_entry(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof journalBody>) {
    return this.prisma.tenant(ctx.orgId).$transaction((tx) =>
      this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: toDate(b.date), memo: b.memo, sourceType: 'MANUAL', createdById: ctx.userId, lines: b.lines }),
    );
  }

  @Post('journal/:id/reverse')
  @RequirePermission('journal_entry:reverse')
  @Validate({ params: idParam, body: reverseBody })
  @Audit('journal.reverse', 'JournalEntry')
  reverse(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof reverseBody>) {
    return this.prisma.tenant(ctx.orgId).$transaction((tx) =>
      this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: id, date: toDate(b.date ?? todayStr()), reason: b.reason, createdById: ctx.userId }),
    );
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
      const parent = await tx.account.findFirst({ where: { code: '1000' }, select: { id: true } });
      const last = await tx.account.findMany({ where: { type: 'ASSET', subtype: { in: ['CASH', 'BANK'] } }, select: { code: true }, orderBy: { code: 'desc' }, take: 1 });
      const code = String((Number(last[0]?.code ?? '1020') || 1020) + 1);
      const account = await tx.account.create({ data: { code, name: b.name, type: 'ASSET', subtype: b.type === 'CASH' ? 'CASH' : 'BANK', parentId: parent?.id, currencyCode: b.currencyCode } as never });
      const bank = await tx.bankAccount.create({ data: { accountId: account.id, name: b.name, type: b.type, bankName: b.bankName, accountNumber: b.accountNumber, currencyCode: b.currencyCode, openingBalance: b.openingBalance, openingBalanceDate: b.openingBalanceDate ? toDate(b.openingBalanceDate) : undefined } as never });
      if (Number(b.openingBalance) > 0) {
        await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date: toDate(b.openingBalanceDate ?? todayStr()), memo: `Opening balance: ${b.name}`, sourceType: 'OPENING_BALANCE', postingKey: `OPENING:${bank.id}`, createdById: ctx.userId,
          lines: [{ account: account.id, debit: b.openingBalance }, { account: 'OPENING_BALANCE_EQUITY', credit: b.openingBalance }] });
      }
      return bank;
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
  createPeriod(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof periodBody>) {
    return this.prisma.tenant(ctx.orgId).fiscalPeriod.create({ data: { name: b.name, startDate: toDate(b.startDate), endDate: toDate(b.endDate) } as never });
  }

  @Post('fiscal-periods/:id/close')
  @RequirePermission('fiscal_period:close')
  @Validate({ params: idParam })
  @Audit('fiscal_period.close', 'FiscalPeriod')
  closePeriod(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.prisma.tenant(ctx.orgId).fiscalPeriod.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date(), closedById: ctx.userId } });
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
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return body;
  }
}

