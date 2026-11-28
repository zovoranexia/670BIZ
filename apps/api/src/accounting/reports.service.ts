import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { badRequest } from '../common/errors.js';
import { D, ZERO, type Dec } from '../common/money.js';

interface BalanceRow {
  id: string;
  code: string;
  name: string;
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  subtype: string | null;
  debit: Dec;
  credit: Dec;
}

const CREDIT_NORMAL = new Set(['LIABILITY', 'EQUITY', 'REVENUE']);
const fmt = (d: Dec) => d.toFixed(4);

/**
 * All reports are computed from the journal (the single source of truth) with
 * set-based SQL, so they are consistent by construction and cannot drift from
 * the ledger. Amounts are returned as 4-dp decimal strings.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Per-account debit/credit totals for entries dated within [from, to] (from = null: since the beginning). */
  private async balances(orgId: string, from: string | null, to: string): Promise<BalanceRow[]> {
    const rows = await this.prisma.$queryRaw<{ id: string; code: string; name: string; type: BalanceRow['type']; subtype: string | null; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>(Prisma.sql`
      SELECT a."id", a."code", a."name", a."type"::text AS "type", a."subtype"::text AS "subtype", COALESCE(t.debit, 0) AS debit, COALESCE(t.credit, 0) AS credit
      FROM "Account" a
      LEFT JOIN (
        SELECT l."accountId", SUM(l."debit") AS debit, SUM(l."credit") AS credit
        FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
        WHERE l."organizationId" = ${orgId}
          AND e."entryDate" <= ${to}::date
          ${from ? Prisma.sql`AND e."entryDate" >= ${from}::date` : Prisma.empty}
        GROUP BY l."accountId"
      ) t ON t."accountId" = a."id"
      WHERE a."organizationId" = ${orgId} AND a."isPostable"
      ORDER BY a."code"`);
    return rows.map((r) => ({ ...r, debit: D(r.debit), credit: D(r.credit) }));
  }

  async trialBalance(orgId: string, asOf: string) {
    const rows = (await this.balances(orgId, null, asOf)).filter((r) => !r.debit.isZero() || !r.credit.isZero());
    const lines = rows.map((r) => {
      const net = r.debit.minus(r.credit);
      return { accountId: r.id, code: r.code, name: r.name, type: r.type, debit: fmt(net.isPositive() ? net : ZERO), credit: fmt(net.isNegative() ? net.abs() : ZERO) };
    });
    const totalDebit = lines.reduce<Dec>((s, l) => s.plus(l.debit), ZERO);
    const totalCredit = lines.reduce<Dec>((s, l) => s.plus(l.credit), ZERO);
    return { asOf, lines, totalDebit: fmt(totalDebit), totalCredit: fmt(totalCredit), balanced: totalDebit.equals(totalCredit) };
  }

  async profitAndLoss(orgId: string, from: string, to: string) {
    if (from > to) throw badRequest('INVALID_RANGE', '"from" must not be after "to"');
    const rows = await this.balances(orgId, from, to);
    const section = (type: 'REVENUE' | 'EXPENSE') => {
      const lines = rows
        .filter((r) => r.type === type)
        .map((r) => ({ accountId: r.id, code: r.code, name: r.name, amount: type === 'REVENUE' ? r.credit.minus(r.debit) : r.debit.minus(r.credit) }))
        .filter((l) => !l.amount.isZero());
      return { lines: lines.map((l) => ({ ...l, amount: fmt(l.amount) })), total: lines.reduce<Dec>((s, l) => s.plus(l.amount), ZERO) };
    };
    const revenue = section('REVENUE');
    const expenses = section('EXPENSE');
    // Cost of goods sold = accounts of subtype COST_OF_GOODS_SOLD; accounts without a subtype fall back to the 5xxx code range.
    const bySubtype = new Map(rows.map((r) => [r.id, r.subtype]));
    const cogs = expenses.lines
      .filter((l) => {
        const st = bySubtype.get(l.accountId);
        return st ? st === 'COST_OF_GOODS_SOLD' : l.code.startsWith('5');
      })
      .reduce<Dec>((s, l) => s.plus(l.amount), ZERO);
    const net = revenue.total.minus(expenses.total);
    return {
      from, to,
      revenue: { lines: revenue.lines, total: fmt(revenue.total) },
      expenses: { lines: expenses.lines, total: fmt(expenses.total) },
      grossProfit: fmt(revenue.total.minus(cogs)),
      netIncome: fmt(net),
    };
  }

  async balanceSheet(orgId: string, asOf: string) {
    const rows = await this.balances(orgId, null, asOf);
    const pick = (type: BalanceRow['type']) => {
      const lines = rows
        .filter((r) => r.type === type)
        .map((r) => ({ accountId: r.id, code: r.code, name: r.name, amount: CREDIT_NORMAL.has(type) ? r.credit.minus(r.debit) : r.debit.minus(r.credit) }))
        .filter((l) => !l.amount.isZero());
      return { lines, total: lines.reduce<Dec>((s, l) => s.plus(l.amount), ZERO) };
    };
    const assets = pick('ASSET');
    const liabilities = pick('LIABILITY');
    const equity = pick('EQUITY');
    // Revenue/expense accounts are not closed into equity in this ledger, so their cumulative result is shown as current earnings.
    const earnings = pick('REVENUE').total.minus(pick('EXPENSE').total);
    const totalEquity = equity.total.plus(earnings);
    const out = (s: { lines: { accountId: string; code: string; name: string; amount: Dec }[]; total: Dec }) => ({ lines: s.lines.map((l) => ({ ...l, amount: fmt(l.amount) })), total: fmt(s.total) });
    return {
      asOf,
      assets: out(assets),
      liabilities: out(liabilities),
      equity: { ...out(equity), currentEarnings: fmt(earnings), totalWithEarnings: fmt(totalEquity) },
      totalAssets: fmt(assets.total),
      totalLiabilitiesAndEquity: fmt(liabilities.total.plus(totalEquity)),
      balanced: assets.total.equals(liabilities.total.plus(totalEquity)),
    };
  }

  /** General ledger of one account with a running balance (in the account's normal-balance direction). */
  async generalLedger(orgId: string, accountId: string, from: string, to: string) {
    const account = await this.prisma.account.findFirst({ where: { id: accountId, organizationId: orgId }, select: { id: true, code: true, name: true, type: true } });
    if (!account) throw badRequest('ACCOUNT_NOT_FOUND', 'Account not found');
    const sign = CREDIT_NORMAL.has(account.type) ? -1 : 1;

    const [opening] = await this.prisma.$queryRaw<{ net: Prisma.Decimal }[]>(Prisma.sql`
      SELECT COALESCE(SUM(l."debit" - l."credit"), 0) AS net
      FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."accountId" = ${accountId} AND e."entryDate" < ${from}::date`);
    const lines = await this.prisma.$queryRaw<{ entryId: string; entryNumber: string; entryDate: Date; memo: string | null; sourceType: string; description: string | null; debit: Prisma.Decimal; credit: Prisma.Decimal; contactId: string | null }[]>(Prisma.sql`
      SELECT e."id" AS "entryId", e."entryNumber", e."entryDate", e."memo", e."sourceType"::text AS "sourceType", l."description", l."debit", l."credit", l."contactId"
      FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."accountId" = ${accountId} AND e."entryDate" BETWEEN ${from}::date AND ${to}::date
      ORDER BY e."entryDate", e."entryNumber", l."lineNumber"`);

    let running = D(opening?.net ?? 0).times(sign);
    const openingBalance = running;
    const out = lines.map((l) => {
      running = running.plus(D(l.debit).minus(l.credit).times(sign));
      return { entryId: l.entryId, entryNumber: l.entryNumber, date: l.entryDate.toISOString().slice(0, 10), memo: l.memo, source: l.sourceType, description: l.description, contactId: l.contactId, debit: fmt(D(l.debit)), credit: fmt(D(l.credit)), balance: fmt(running) };
    });
    return { account, from, to, openingBalance: fmt(openingBalance), lines: out, closingBalance: fmt(running) };
  }

  /** Direct-method cash flow: movement of all bank/cash/wallet accounts grouped by what caused it. */
  async cashFlow(orgId: string, from: string, to: string) {
    const bankAccounts = await this.prisma.bankAccount.findMany({ where: { organizationId: orgId }, select: { accountId: true } });
    const ids = bankAccounts.map((b) => b.accountId);
    if (!ids.length) return { from, to, openingBalance: fmt(ZERO), inflows: [], outflows: [], netChange: fmt(ZERO), closingBalance: fmt(ZERO) };
    const [open] = await this.prisma.$queryRaw<{ net: Prisma.Decimal }[]>(Prisma.sql`
      SELECT COALESCE(SUM(l."debit" - l."credit"), 0) AS net FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."accountId" IN (${Prisma.join(ids)}) AND e."entryDate" < ${from}::date`);
    const moves = await this.prisma.$queryRaw<{ source: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>(Prisma.sql`
      SELECT e."sourceType"::text AS source, SUM(l."debit") AS debit, SUM(l."credit") AS credit
      FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."accountId" IN (${Prisma.join(ids)}) AND e."entryDate" BETWEEN ${from}::date AND ${to}::date
      GROUP BY e."sourceType" ORDER BY e."sourceType"`);
    const inflows = moves.map((m) => ({ source: m.source, amount: D(m.debit).minus(m.credit) })).filter((m) => m.amount.isPositive());
    const outflows = moves.map((m) => ({ source: m.source, amount: D(m.credit).minus(m.debit) })).filter((m) => m.amount.isPositive());
    const totalIn = inflows.reduce<Dec>((s, m) => s.plus(m.amount), ZERO);
    const totalOut = outflows.reduce<Dec>((s, m) => s.plus(m.amount), ZERO);
    const opening = D(open?.net ?? 0);
    return {
      from, to,
      openingBalance: fmt(opening),
      inflows: inflows.map((m) => ({ source: m.source, amount: fmt(m.amount) })),
      outflows: outflows.map((m) => ({ source: m.source, amount: fmt(m.amount) })),
      totalInflows: fmt(totalIn), totalOutflows: fmt(totalOut),
      netChange: fmt(totalIn.minus(totalOut)),
      closingBalance: fmt(opening.plus(totalIn).minus(totalOut)),
    };
  }

  /** Customer (AR) or supplier (AP) statement: every ledger line tagged with the contact, with running balance. */
  async contactStatement(orgId: string, contactId: string, from: string, to: string, opts: { portal?: boolean } = {}) {
    const contact = await this.prisma.contact.findFirst({ where: { id: contactId, organizationId: orgId }, select: { id: true, name: true, isCustomer: true, isSupplier: true } });
    if (!contact) throw badRequest('CONTACT_NOT_FOUND', 'Contact not found');
    const arAp = await this.prisma.account.findMany({ where: { organizationId: orgId, systemKey: { in: ['ACCOUNTS_RECEIVABLE', 'ACCOUNTS_PAYABLE'] } }, select: { id: true, systemKey: true } });
    // Customer-facing callers (portal) only ever see the receivable side and never the staff-written memos.
    const ids = arAp.filter((a) => !opts.portal || a.systemKey === 'ACCOUNTS_RECEIVABLE').map((a) => a.id);
    if (!ids.length) return { contact, from, to, openingBalance: fmt(ZERO), lines: [], closingBalance: fmt(ZERO) };
    const sign = (id: string) => (arAp.find((a) => a.id === id)?.systemKey === 'ACCOUNTS_PAYABLE' ? -1 : 1);
    const [open] = await this.prisma.$queryRaw<{ net: Prisma.Decimal }[]>(Prisma.sql`
      SELECT COALESCE(SUM(l."debit" - l."credit"), 0) AS net FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."contactId" = ${contactId} AND l."accountId" IN (${Prisma.join(ids)}) AND e."entryDate" < ${from}::date`);
    const lines = await this.prisma.$queryRaw<{ entryNumber: string; entryDate: Date; memo: string | null; sourceType: string; accountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>(Prisma.sql`
      SELECT e."entryNumber", e."entryDate", e."memo", e."sourceType"::text AS "sourceType", l."accountId", l."debit", l."credit"
      FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
      WHERE l."organizationId" = ${orgId} AND l."contactId" = ${contactId} AND l."accountId" IN (${Prisma.join(ids)})
        AND e."entryDate" BETWEEN ${from}::date AND ${to}::date
      ORDER BY e."entryDate", e."entryNumber", l."lineNumber"`);
    // Positive balance = the contact owes us (AR) / we owe them (AP shown positive in its own direction).
    // The direction comes from the contact's very first AR/AP line (not from the first line in the range), so the opening
    // and closing balances keep the same sign when the chosen range has no movements.
    const used = await this.prisma.$queryRaw<{ accountId: string }[]>(Prisma.sql`
      SELECT DISTINCT l."accountId" FROM "JournalLine" l
      WHERE l."organizationId" = ${orgId} AND l."contactId" = ${contactId} AND l."accountId" IN (${Prisma.join(ids)})`);
    // A pure supplier (payable lines only) is shown in the payable direction. Everything else, including a contact that is
    // both customer and supplier, is shown as "what they owe us": payable lines then net off against the receivable.
    const dir = used.length > 0 && used.every((u) => sign(u.accountId) === -1) ? -1 : 1;
    let running = D(open?.net ?? 0).times(dir);
    const opening = running;
    const rows = lines.map((l) => {
      running = running.plus(D(l.debit).minus(l.credit).times(dir));
      return { entryNumber: l.entryNumber, date: l.entryDate.toISOString().slice(0, 10), memo: opts.portal ? null : l.memo, source: l.sourceType, debit: fmt(D(l.debit)), credit: fmt(D(l.credit)), balance: fmt(running) };
    });
    return { contact, from, to, openingBalance: fmt(opening), lines: rows, closingBalance: fmt(running) };
  }
}

/** Minimal RFC 4180 CSV writer for report exports. */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    // Neutralise spreadsheet formula injection (=, +, -, @, tab, CR or LF at cell start) on text cells.
    const isNumeric = /^-?\d+(\.\d+)?$/.test(s);
    const safe = typeof v === 'string' && !isNumeric && /^[=+\-@\t\r\n]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}
