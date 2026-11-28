import { Injectable } from '@nestjs/common';
import { Prisma, type JournalSource, type SystemAccountKey } from '@prisma/client';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { r4, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';

/** A transaction client (tenant-scoped or plain). Only the delegates the engine needs. */
export type LedgerTx = Pick<Prisma.TransactionClient, 'account' | 'journalEntry' | 'organization' | '$queryRaw' | '$executeRaw'>;

/** Tenant-scoped transactions behave identically to plain ones for the ledger (it filters by organizationId itself). */
export const asLedgerTx = (tx: unknown): LedgerTx => tx as LedgerTx;

export interface PostLine {
  /** Chart code ("1100"), system key ("ACCOUNTS_RECEIVABLE") or account id. */
  account: string;
  debit?: Prisma.Decimal.Value;
  credit?: Prisma.Decimal.Value;
  description?: string;
  contactId?: string;
  projectId?: string;
}

export interface PostInput {
  organizationId: string;
  date: Date;
  memo?: string;
  sourceType: JournalSource;
  sourceId?: string;
  /** Idempotency key for system postings: the same business event can never post twice. */
  postingKey?: string;
  createdById?: string;
  lines: PostLine[];
}

export interface PostResult {
  id: string;
  entryNumber: string;
  /** False when `postingKey` matched an existing entry (idempotent replay). */
  created: boolean;
}

const SYSTEM_KEYS = new Set<string>([
  'ACCOUNTS_RECEIVABLE', 'ACCOUNTS_PAYABLE', 'SALES_REVENUE', 'SALES_DISCOUNTS', 'INVENTORY', 'COGS', 'TAX_PAYABLE', 'TAX_RECEIVABLE',
  'RETAINED_EARNINGS', 'OPENING_BALANCE_EQUITY', 'FX_GAIN_LOSS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'DEPRECIATION_EXPENSE',
  'ACCUMULATED_DEPRECIATION', 'EXPENSE_CLAIMS_PAYABLE', 'CUSTOMER_DEPOSITS', 'UNCATEGORIZED_INCOME', 'UNCATEGORIZED_EXPENSE', 'ROUNDING',
]);

/**
 * Atomic double-entry posting engine.
 *
 * Guarantees (application layer; the DB enforces the same rules independently
 * via the ledger_integrity migration, so a bug here still cannot corrupt books):
 *  - an entry has >= 2 lines, each strictly one-sided and positive;
 *  - SUM(debit) = SUM(credit), compared with exact decimal arithmetic;
 *  - only active, postable accounts of the SAME organization are used;
 *  - the journal is append-only: corrections are reversing entries (`reverse`);
 *  - system postings are idempotent through `postingKey`.
 *
 * Always call inside the transaction that changes the business document, so the
 * document and its journal entry commit or roll back together.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly numbering: NumberingService) {}

  async post(tx: LedgerTx, input: PostInput): Promise<PostResult> {
    if (input.postingKey) {
      const existing = await tx.journalEntry.findFirst({ where: { organizationId: input.organizationId, postingKey: input.postingKey }, select: { id: true, entryNumber: true } });
      if (existing) return { ...existing, created: false };
    }

    const lines = input.lines
      .map((l) => ({ ...l, debit: r4(l.debit ?? 0), credit: r4(l.credit ?? 0) }))
      .filter((l) => !l.debit.isZero() || !l.credit.isZero());
    if (lines.length < 2) throw badRequest('LEDGER_TOO_FEW_LINES', 'A journal entry needs at least two non-zero lines');
    for (const l of lines) {
      if (l.debit.isNegative() || l.credit.isNegative()) throw badRequest('LEDGER_NEGATIVE_AMOUNT', 'Debit and credit amounts cannot be negative');
      if (!l.debit.isZero() && !l.credit.isZero()) throw badRequest('LEDGER_TWO_SIDED_LINE', 'A line must be either a debit or a credit, not both');
    }
    const totalDebit = lines.reduce<Dec>((s, l) => s.plus(l.debit), ZERO);
    const totalCredit = lines.reduce<Dec>((s, l) => s.plus(l.credit), ZERO);
    if (!totalDebit.equals(totalCredit)) {
      throw unprocessable('LEDGER_UNBALANCED', `Entry is not balanced: debit ${totalDebit.toFixed(4)} vs credit ${totalCredit.toFixed(4)}`, { debit: totalDebit.toFixed(4), credit: totalCredit.toFixed(4) });
    }

    const accounts = await this.resolveAccounts(tx, input.organizationId, lines.map((l) => l.account));
    const org = await tx.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { baseCurrencyCode: true } });
    const entryNumber = await this.numbering.next(tx, input.organizationId, 'JOURNAL', input.date);

    try {
      const entry = await tx.journalEntry.create({
        data: {
          organizationId: input.organizationId,
          entryNumber,
          entryDate: input.date,
          memo: input.memo,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          postingKey: input.postingKey,
          currencyCode: org.baseCurrencyCode,
          createdById: input.createdById,
          lines: {
            create: lines.map((l, i) => ({
              organizationId: input.organizationId,
              lineNumber: i + 1,
              accountId: accounts.get(l.account)!,
              debit: l.debit,
              credit: l.credit,
              description: l.description,
              contactId: l.contactId,
              projectId: l.projectId,
            })),
          },
        },
        select: { id: true, entryNumber: true },
      });
      return { ...entry, created: true };
    } catch (e) {
      // Lost a race on postingKey: the other transaction's entry is the idempotent result.
      if (input.postingKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const existing = await tx.journalEntry.findFirst({ where: { organizationId: input.organizationId, postingKey: input.postingKey }, select: { id: true, entryNumber: true } });
        if (existing) return { ...existing, created: false };
      }
      throw e;
    }
  }

  /**
   * Corrects an entry by posting its mirror image (debits and credits swapped) and
   * linking it with `reversalOfId`. UNIQUE(reversalOfId) means an entry can be
   * reversed at most once, even under concurrent requests.
   */
  async reverse(tx: LedgerTx, input: { organizationId: string; entryId: string; date: Date; reason?: string; createdById?: string }): Promise<PostResult> {
    const original = await tx.journalEntry.findFirst({
      where: { id: input.entryId, organizationId: input.organizationId },
      include: { lines: { orderBy: { lineNumber: 'asc' } }, reversedBy: { select: { id: true } } },
    });
    if (!original) throw notFound('Journal entry');
    if (original.reversalOfId) throw conflict('ENTRY_IS_REVERSAL', 'A reversing entry cannot itself be reversed; post a new entry instead');
    if (original.reversedBy) throw conflict('ALREADY_REVERSED', 'This entry has already been reversed');

    const numbering = await this.numbering.next(tx, input.organizationId, 'JOURNAL', input.date);
    try {
      const entry = await tx.journalEntry.create({
        data: {
          organizationId: input.organizationId,
          entryNumber: numbering,
          entryDate: input.date,
          memo: `Reversal of ${original.entryNumber}${input.reason ? `: ${input.reason}` : ''}`,
          sourceType: 'REVERSAL',
          sourceId: original.id,
          postingKey: `REVERSAL:${original.id}`,
          reversalOfId: original.id,
          currencyCode: original.currencyCode,
          exchangeRate: original.exchangeRate,
          createdById: input.createdById,
          lines: {
            create: original.lines.map((l, i) => ({
              organizationId: input.organizationId,
              lineNumber: i + 1,
              accountId: l.accountId,
              debit: l.credit,
              credit: l.debit,
              description: l.description ? `Reversal: ${l.description}` : 'Reversal',
              contactId: l.contactId,
              projectId: l.projectId,
            })),
          },
        },
        select: { id: true, entryNumber: true },
      });
      return { ...entry, created: true };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('ALREADY_REVERSED', 'This entry has already been reversed');
      throw e;
    }
  }

  private async resolveAccounts(tx: LedgerTx, organizationId: string, refs: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(refs)];
    const systemKeys = unique.filter((r) => SYSTEM_KEYS.has(r)) as SystemAccountKey[];
    const rows = await tx.account.findMany({
      where: { organizationId, OR: [{ code: { in: unique } }, { id: { in: unique } }, ...(systemKeys.length ? [{ systemKey: { in: systemKeys } }] : [])] },
      select: { id: true, code: true, systemKey: true, isActive: true, isPostable: true, name: true },
    });
    const out = new Map<string, string>();
    for (const ref of unique) {
      // A system key always means the system account: a user-created account whose free-text code happens to equal
      // a key (e.g. "TAX_PAYABLE") must not capture the engine's automatic postings.
      const acc = (SYSTEM_KEYS.has(ref) ? rows.find((a) => a.systemKey === ref) : undefined) ?? rows.find((a) => a.code === ref) ?? rows.find((a) => a.id === ref) ?? rows.find((a) => a.systemKey === ref);
      if (!acc) throw badRequest('LEDGER_ACCOUNT_NOT_FOUND', `Account "${ref}" does not exist in this organization`);
      if (!acc.isActive) throw badRequest('LEDGER_ACCOUNT_INACTIVE', `Account ${acc.code} ${acc.name} is inactive`);
      if (!acc.isPostable) throw badRequest('LEDGER_ACCOUNT_NOT_POSTABLE', `Account ${acc.code} ${acc.name} is a header account and cannot be posted to`);
      out.set(ref, acc.id);
    }
    return out;
  }
}

