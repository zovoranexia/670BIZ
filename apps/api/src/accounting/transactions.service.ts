import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { assertPeriodOpen } from './fiscal.js';
import { asLedgerTx, LedgerService, type PostLine } from './ledger.service.js';
import { advisoryLock, lockRow } from './locks.js';
import type { TransactionCreate, TransactionList } from './ops.schemas.js';
import { fix4, POST_TX } from './money4.js';
import { toCsv } from './reports.service.js';

const INCLUDE = {
  bankAccount: { select: { id: true, name: true, currencyCode: true } },
  account: { select: { id: true, code: true, name: true } },
  category: { select: { id: true, name: true } },
  contact: { select: { id: true, name: true } },
} as const;

/**
 * Simple income / expense entries against a bank or cash account.
 *
 *   INCOME : Dr bank (gross)            Cr revenue account (net)   Cr tax payable (tax)
 *   EXPENSE: Dr expense account (net)   Dr tax receivable (tax)    Cr bank (gross)
 *
 * `amount` is the gross (tax-inclusive) figure, the tax part is carved out of it with exact decimals.
 * Every post happens in the same DB transaction as the document row; voiding posts the mirror entry.
 */
@Injectable()
export class TransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
  ) {}

  private where(q: Partial<TransactionList>): Prisma.TransactionWhereInput {
    const and: Prisma.TransactionWhereInput[] = [];
    if (q.type) and.push({ type: q.type });
    if (q.status) and.push({ status: q.status });
    if (q.bankAccountId) and.push({ bankAccountId: q.bankAccountId });
    if (q.contactId) and.push({ contactId: q.contactId });
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.accountId) and.push({ accountId: q.accountId });
    if (q.from) and.push({ transactionDate: { gte: toDate(q.from) } });
    if (q.to) and.push({ transactionDate: { lte: toDate(q.to) } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ number: contains }, { description: contains }, { reference: contains }, { contact: { name: contains } }, { account: { name: contains } }] });
    }
    return and.length ? { AND: and } : {};
  }

  async list(ctx: AuthContext, q: TransactionList) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = this.where(q);
    const [items, total, sums] = await Promise.all([
      db.transaction.findMany({ where, include: INCLUDE, orderBy: [{ transactionDate: 'desc' }, { number: 'desc' }], ...skipTake(q) }),
      db.transaction.count({ where }),
      // Totals cover every POSTED row matching the filter (not just the page), grouped by type.
      db.transaction.groupBy({ by: ['type'], where: { AND: [where, { status: 'POSTED' }] }, _sum: { amount: true } }),
    ]);
    const income = D(sums.find((s) => s.type === 'INCOME')?._sum.amount ?? 0);
    const expense = D(sums.find((s) => s.type === 'EXPENSE')?._sum.amount ?? 0);
    return { ...paged(items.map((r) => fix4(r, ['amount', 'taxAmount'])), total, q), totals: { income: income.toFixed(4), expense: expense.toFixed(4), net: income.minus(expense).toFixed(4) } };
  }

  async exportCsv(ctx: AuthContext, q: TransactionList): Promise<string> {
    const rows = await this.prisma.tenant(ctx.orgId).transaction.findMany({ where: this.where(q), include: INCLUDE, orderBy: [{ transactionDate: 'desc' }, { number: 'desc' }], take: 10_000 });
    return toCsv(
      ['Number', 'Date', 'Type', 'Status', 'Bank account', 'Account', 'Category', 'Contact', 'Reference', 'Description', 'Currency', 'Tax', 'Amount'],
      rows.map((r) => [r.number, r.transactionDate.toISOString().slice(0, 10), r.type, r.status, r.bankAccount.name, `${r.account.code} ${r.account.name}`, r.category?.name, r.contact?.name, r.reference, r.description, r.currencyCode, D(r.taxAmount).toFixed(4), D(r.amount).toFixed(4)]),
    );
  }

  async get(ctx: AuthContext, id: string) {
    const t = await this.prisma.tenant(ctx.orgId).transaction.findUnique({ where: { id }, include: INCLUDE });
    if (!t) throw notFound('Transaction');
    const ids = [t.journalEntryId, t.voidJournalEntryId].filter((x): x is string => !!x);
    const entries = ids.length ? await this.prisma.tenant(ctx.orgId).journalEntry.findMany({ where: { id: { in: ids } }, select: { id: true, entryNumber: true } }) : [];
    return {
      ...fix4(t, ['amount', 'taxAmount']),
      journalEntry: entries.find((e) => e.id === t.journalEntryId) ?? null,
      voidJournalEntry: entries.find((e) => e.id === t.voidJournalEntryId) ?? null,
    };
  }

  async create(ctx: AuthContext, dto: TransactionCreate) {
    const date = toDate(dto.transactionDate ?? todayStr());
    const gross = r4(dto.amount);
    const id = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const postingKey = dto.idempotencyKey ? `TXN:${dto.idempotencyKey}` : undefined;
      if (postingKey) {
        // Serialise same-key requests so a double submit can only ever create one transaction.
        await advisoryLock(tx, `${ctx.orgId}:${postingKey}`);
        const prior = await tx.journalEntry.findFirst({ where: { postingKey }, select: { sourceId: true } });
        if (prior?.sourceId) {
          const existing = await tx.transaction.findUnique({ where: { id: prior.sourceId } });
          if (existing && (existing.bankAccountId !== dto.bankAccountId || existing.type !== dto.type || !D(existing.amount).equals(gross))) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different transaction');
          }
          return { id: prior.sourceId, replayed: true };
        }
      }

      const bank = await tx.bankAccount.findUnique({ where: { id: dto.bankAccountId } });
      if (!bank) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank or cash account not found');
      if (!bank.isActive) throw unprocessable('BANK_ACCOUNT_INACTIVE', 'This bank account is inactive');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
      if (bank.currencyCode !== org.baseCurrencyCode) {
        throw unprocessable('FX_NOT_ENABLED', `Transactions are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
      }

      const counter = await this.resolveCounterAccount(tx, dto);
      if (dto.contactId && !(await tx.contact.findFirst({ where: { id: dto.contactId, deletedAt: null }, select: { id: true } }))) throw badRequest('CONTACT_NOT_FOUND', 'Contact not found');

      let tax: Dec = ZERO;
      let taxAccount: string | undefined;
      if (dto.taxRateId) {
        const rate = await tx.taxRate.findFirst({ where: { id: dto.taxRateId, isActive: true } });
        if (!rate) throw badRequest('TAX_RATE_NOT_FOUND', 'Tax rate does not exist or is inactive');
        const pct = D(rate.ratePercent);
        tax = r4(gross.times(pct).dividedBy(D(100).plus(pct)));
        taxAccount = rate.accountId ?? (dto.type === 'INCOME' ? 'TAX_PAYABLE' : 'TAX_RECEIVABLE');
      }
      const net = gross.minus(tax);
      if (net.lte(0)) throw unprocessable('INVALID_AMOUNT', 'The amount after tax must be greater than zero');

      await assertPeriodOpen(tx, ctx.orgId, date);
      const number = await this.numbering.next(tx, ctx.orgId, 'TRANSACTION', date);
      const row = await tx.transaction.create({
        data: {
          number, type: dto.type, status: 'POSTED', transactionDate: date, bankAccountId: bank.id, categoryId: counter.categoryId, accountId: counter.accountId, contactId: dto.contactId,
          amount: gross, currencyCode: bank.currencyCode, taxRateId: dto.taxRateId, taxAmount: tax, description: dto.description, reference: dto.reference, createdById: ctx.userId,
        } as never,
        select: { id: true },
      });

      const memo = dto.description ?? `${dto.type === 'INCOME' ? 'Income' : 'Expense'} ${number}`;
      const lines: PostLine[] =
        dto.type === 'INCOME'
          ? [{ account: bank.accountId, debit: gross, description: memo }, { account: counter.accountId, credit: net, description: memo }, ...(tax.gt(0) ? [{ account: taxAccount!, credit: tax, description: `Tax on ${number}` }] : [])]
          : [{ account: counter.accountId, debit: net, description: memo }, ...(tax.gt(0) ? [{ account: taxAccount!, debit: tax, description: `Tax on ${number}` }] : []), { account: bank.accountId, credit: gross, description: memo }];
      const je = await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId, date, memo: `${number}: ${memo}`, sourceType: 'TRANSACTION', sourceId: row.id, postingKey: postingKey ?? `TRANSACTION:${row.id}`, createdById: ctx.userId, lines,
      });
      await tx.transaction.update({ where: { id: row.id }, data: { journalEntryId: je.id } });
      return { id: row.id, replayed: false };
    }, POST_TX);
    return { ...(await this.get(ctx, id.id)), replayed: id.replayed };
  }

  /** Revenue/expense account for a transaction: explicit category, explicit account, or the system "uncategorized" account. */
  private async resolveCounterAccount(tx: TenantTx, dto: Pick<TransactionCreate, 'type' | 'categoryId' | 'accountId'>): Promise<{ accountId: string; categoryId?: string }> {
    const wantedType = dto.type === 'INCOME' ? 'REVENUE' : 'EXPENSE';
    let accountId = dto.accountId;
    let categoryId: string | undefined;
    if (dto.categoryId) {
      const cat = await tx.transactionCategory.findUnique({ where: { id: dto.categoryId } });
      if (!cat || !cat.isActive) throw badRequest('CATEGORY_NOT_FOUND', 'Category not found or inactive');
      if (cat.type !== dto.type) throw unprocessable('CATEGORY_TYPE_MISMATCH', `This is a${cat.type === 'INCOME' ? 'n income' : 'n expense'} category`);
      if (accountId && accountId !== cat.accountId) throw badRequest('CATEGORY_ACCOUNT_MISMATCH', 'The account does not belong to the selected category');
      accountId = cat.accountId;
      categoryId = cat.id;
    }
    if (!accountId) {
      const sys = await tx.account.findFirst({ where: { systemKey: dto.type === 'INCOME' ? 'UNCATEGORIZED_INCOME' : 'UNCATEGORIZED_EXPENSE' }, select: { id: true } });
      if (!sys) throw unprocessable('ACCOUNT_REQUIRED', 'Choose a revenue/expense account or category');
      return { accountId: sys.id, categoryId };
    }
    const acc = await tx.account.findUnique({ where: { id: accountId }, select: { id: true, type: true, isActive: true, isPostable: true, code: true } });
    if (!acc) throw badRequest('ACCOUNT_NOT_FOUND', 'Account not found');
    if (acc.type !== wantedType) throw unprocessable('ACCOUNT_TYPE_MISMATCH', `${dto.type === 'INCOME' ? 'Income' : 'Expenses'} must be booked to a ${wantedType.toLowerCase()} account`);
    if (!acc.isActive || !acc.isPostable) throw unprocessable('ACCOUNT_NOT_POSTABLE', `Account ${acc.code} cannot be posted to`);
    return { accountId: acc.id, categoryId };
  }

  /** Non-financial corrections only; amounts are fixed once posted (void and re-enter instead). */
  async update(ctx: AuthContext, id: string, dto: { description?: string | null; reference?: string | null; contactId?: string | null }) {
    const db = this.prisma.tenant(ctx.orgId);
    const t = await db.transaction.findUnique({ where: { id }, select: { status: true } });
    if (!t) throw notFound('Transaction');
    if (t.status === 'VOID') throw conflict('TRANSACTION_VOID', 'A void transaction cannot be edited');
    if (dto.contactId && !(await db.contact.findFirst({ where: { id: dto.contactId, deletedAt: null }, select: { id: true } }))) throw badRequest('CONTACT_NOT_FOUND', 'Contact not found');
    await db.transaction.update({ where: { id }, data: dto });
    return this.get(ctx, id);
  }

  /** Voiding = mirror entry in the ledger + status VOID, atomically; the row is kept for the audit trail. */
  async void(ctx: AuthContext, id: string, dto: { date?: string; reason?: string }) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      if (!(await lockRow(tx, 'Transaction', id, ctx.orgId))) throw notFound('Transaction');
      const t = await tx.transaction.findUniqueOrThrow({ where: { id } });
      if (t.status === 'VOID') throw conflict('TRANSACTION_VOID', 'This transaction is already void');
      if (!t.journalEntryId) throw conflict('NOT_POSTED', 'This transaction has no ledger entry to reverse');
      const date = toDate(dto.date ?? todayStr());
      await assertPeriodOpen(tx, ctx.orgId, date);
      const rev = await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: t.journalEntryId, date, reason: dto.reason ?? `Transaction ${t.number} voided`, createdById: ctx.userId });
      await tx.transaction.update({ where: { id }, data: { status: 'VOID', voidJournalEntryId: rev.id } });
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ categories
  listCategories(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).transactionCategory.findMany({ include: { account: { select: { id: true, code: true, name: true } } }, orderBy: [{ type: 'asc' }, { name: 'asc' }] });
  }

  async createCategory(ctx: AuthContext, dto: { name: string; type: 'INCOME' | 'EXPENSE'; accountId: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    await this.assertCategoryAccount(db, dto.type, dto.accountId);
    return db.transactionCategory.create({ data: { name: dto.name, type: dto.type, accountId: dto.accountId } as never });
  }

  async updateCategory(ctx: AuthContext, id: string, dto: { name?: string; accountId?: string; isActive?: boolean }) {
    const db = this.prisma.tenant(ctx.orgId);
    const cat = await db.transactionCategory.findUnique({ where: { id } });
    if (!cat) throw notFound('Category');
    if (dto.accountId) await this.assertCategoryAccount(db, cat.type, dto.accountId);
    return db.transactionCategory.update({ where: { id }, data: dto });
  }

  private async assertCategoryAccount(db: { account: TenantTx['account'] }, type: 'INCOME' | 'EXPENSE', accountId: string) {
    const acc = await db.account.findUnique({ where: { id: accountId }, select: { type: true, isPostable: true } });
    if (!acc) throw badRequest('ACCOUNT_NOT_FOUND', 'Account not found');
    if (acc.type !== (type === 'INCOME' ? 'REVENUE' : 'EXPENSE') || !acc.isPostable) throw unprocessable('ACCOUNT_TYPE_MISMATCH', 'Pick a postable revenue account for income categories and an expense account for expense categories');
  }
}
