import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, r4 } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertPeriodOpen } from './fiscal.js';
import { asLedgerTx, LedgerService, type PostLine } from './ledger.service.js';
import { advisoryLock, lockRow } from './locks.js';
import { fix4, POST_TX } from './money4.js';
import type { TransferCreate, TransferList } from './ops.schemas.js';

const INCLUDE = {
  fromAccount: { select: { id: true, name: true, currencyCode: true } },
  toAccount: { select: { id: true, name: true, currencyCode: true } },
} as const;

/**
 * Transfers between two of the organization's bank / cash accounts (same currency only).
 * One balanced entry: Dr destination (amount), Dr bank charges (fee), Cr source (amount + fee).
 * A transfer has no status column: it is VOID exactly when its journal entry has been reversed.
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
  ) {}

  /** Ids of transfer entries that have a reversing entry. */
  private async voidedEntryIds(ctx: AuthContext): Promise<Set<string>> {
    const rows = await this.prisma.tenant(ctx.orgId).journalEntry.findMany({ where: { sourceType: 'REVERSAL', reversalOf: { sourceType: 'TRANSFER' } }, select: { reversalOfId: true } });
    return new Set(rows.map((r) => r.reversalOfId).filter((x): x is string => !!x));
  }

  async list(ctx: AuthContext, q: TransferList) {
    const db = this.prisma.tenant(ctx.orgId);
    const voided = await this.voidedEntryIds(ctx);
    const and: Prisma.TransferWhereInput[] = [];
    if (q.bankAccountId) and.push({ OR: [{ fromBankAccountId: q.bankAccountId }, { toBankAccountId: q.bankAccountId }] });
    if (q.from) and.push({ transferDate: { gte: toDate(q.from) } });
    if (q.to) and.push({ transferDate: { lte: toDate(q.to) } });
    if (q.status === 'VOID') and.push({ journalEntryId: { in: [...voided] } });
    if (q.status === 'POSTED') and.push({ journalEntryId: { notIn: [...voided] } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ number: contains }, { reference: contains }, { description: contains }, { fromAccount: { name: contains } }, { toAccount: { name: contains } }] });
    }
    const where: Prisma.TransferWhereInput = and.length ? { AND: and } : {};
    const [items, total] = await Promise.all([
      db.transfer.findMany({ where, include: INCLUDE, orderBy: [{ transferDate: 'desc' }, { number: 'desc' }], ...skipTake(q) }),
      db.transfer.count({ where }),
    ]);
    return paged(items.map((t) => ({ ...fix4(t, ['amount', 'toAmount', 'feeAmount']), status: t.journalEntryId && voided.has(t.journalEntryId) ? 'VOID' : 'POSTED' })), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const t = await db.transfer.findUnique({ where: { id }, include: INCLUDE });
    if (!t) throw notFound('Transfer');
    const entry = t.journalEntryId ? await db.journalEntry.findUnique({ where: { id: t.journalEntryId }, select: { id: true, entryNumber: true, reversedBy: { select: { id: true, entryNumber: true } } } }) : null;
    return { ...fix4(t, ['amount', 'toAmount', 'feeAmount']), status: entry?.reversedBy ? 'VOID' : 'POSTED', journalEntry: entry ? { id: entry.id, entryNumber: entry.entryNumber } : null, voidJournalEntry: entry?.reversedBy ?? null };
  }

  async create(ctx: AuthContext, dto: TransferCreate) {
    const date = toDate(dto.transferDate ?? todayStr());
    const amount = r4(dto.amount);
    const fee = r4(dto.feeAmount ?? 0);
    if (dto.fromBankAccountId === dto.toBankAccountId) throw badRequest('TRANSFER_SAME_ACCOUNT', 'Choose two different accounts');

    const result = await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const postingKey = dto.idempotencyKey ? `TRF:${dto.idempotencyKey}` : undefined;
      if (postingKey) {
        await advisoryLock(tx, `${ctx.orgId}:${postingKey}`);
        const prior = await tx.journalEntry.findFirst({ where: { postingKey }, select: { sourceId: true } });
        if (prior?.sourceId) {
          const existing = await tx.transfer.findUnique({ where: { id: prior.sourceId } });
          if (existing && (existing.fromBankAccountId !== dto.fromBankAccountId || existing.toBankAccountId !== dto.toBankAccountId || !D(existing.amount).equals(amount))) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different transfer');
          }
          return { id: prior.sourceId, replayed: true };
        }
      }

      const banks = await tx.bankAccount.findMany({ where: { id: { in: [dto.fromBankAccountId, dto.toBankAccountId] } } });
      const from = banks.find((b) => b.id === dto.fromBankAccountId);
      const to = banks.find((b) => b.id === dto.toBankAccountId);
      if (!from || !to) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank or cash account not found');
      if (!from.isActive || !to.isActive) throw unprocessable('BANK_ACCOUNT_INACTIVE', 'Both accounts must be active');
      if (from.currencyCode !== to.currencyCode) {
        throw unprocessable('TRANSFER_CURRENCY_MISMATCH', `Transfers are only possible between accounts of the same currency (${from.currencyCode} vs ${to.currencyCode})`);
      }
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
      if (from.currencyCode !== org.baseCurrencyCode) {
        throw unprocessable('FX_NOT_ENABLED', `Transfers are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
      }

      let feeRef: string | undefined;
      if (fee.gt(0)) {
        if (dto.feeAccountId) {
          const acc = await tx.account.findUnique({ where: { id: dto.feeAccountId }, select: { id: true, type: true } });
          if (!acc) throw badRequest('ACCOUNT_NOT_FOUND', 'Fee account not found');
          if (acc.type !== 'EXPENSE') throw unprocessable('ACCOUNT_TYPE_MISMATCH', 'The fee must be booked to an expense account');
          feeRef = acc.id;
        } else {
          feeRef = (await tx.account.findFirst({ where: { code: '6170', type: 'EXPENSE', isActive: true }, select: { id: true } }))?.id ?? 'UNCATEGORIZED_EXPENSE';
        }
      }

      await assertPeriodOpen(tx, ctx.orgId, date);
      const number = await this.numbering.next(tx, ctx.orgId, 'TRANSFER', date);
      const row = await tx.transfer.create({
        data: { number, transferDate: date, fromBankAccountId: from.id, toBankAccountId: to.id, amount, toAmount: amount, feeAmount: fee, reference: dto.reference, description: dto.description, createdById: ctx.userId } as never,
        select: { id: true },
      });
      const memo = dto.description ?? `Transfer ${from.name} to ${to.name}`;
      const lines: PostLine[] = [
        { account: to.accountId, debit: amount, description: memo },
        ...(fee.gt(0) ? [{ account: feeRef!, debit: fee, description: `Transfer fee ${number}` }] : []),
        { account: from.accountId, credit: amount.plus(fee), description: memo },
      ];
      const je = await this.ledger.post(asLedgerTx(tx), { organizationId: ctx.orgId, date, memo: `${number}: ${memo}`, sourceType: 'TRANSFER', sourceId: row.id, postingKey: postingKey ?? `TRANSFER:${row.id}`, createdById: ctx.userId, lines });
      await tx.transfer.update({ where: { id: row.id }, data: { journalEntryId: je.id } });
      return { id: row.id, replayed: false };
    }, POST_TX);
    return { ...(await this.get(ctx, result.id)), replayed: result.replayed };
  }

  async void(ctx: AuthContext, id: string, dto: { date?: string; reason?: string }) {
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      if (!(await lockRow(tx, 'Transfer', id, ctx.orgId))) throw notFound('Transfer');
      const t = await tx.transfer.findUniqueOrThrow({ where: { id } });
      if (!t.journalEntryId) throw conflict('NOT_POSTED', 'This transfer has no ledger entry to reverse');
      const existing = await tx.journalEntry.findFirst({ where: { reversalOfId: t.journalEntryId }, select: { id: true } });
      if (existing) throw conflict('TRANSFER_VOID', 'This transfer is already void');
      const date = toDate(dto.date ?? todayStr());
      await assertPeriodOpen(tx, ctx.orgId, date);
      await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: t.journalEntryId, date, reason: dto.reason ?? `Transfer ${t.number} voided`, createdById: ctx.userId });
    });
    return this.get(ctx, id);
  }
}
