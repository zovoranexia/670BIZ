import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

type Db = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

const DEFAULTS: Record<string, { prefix: string; padding: number }> = {
  INVOICE: { prefix: 'INV-', padding: 5 }, QUOTE: { prefix: 'QUO-', padding: 5 }, SALES_ORDER: { prefix: 'SO-', padding: 5 },
  CREDIT_NOTE: { prefix: 'CN-', padding: 5 }, PAYMENT: { prefix: 'PAY-', padding: 5 }, BILL: { prefix: 'BILL-', padding: 5 },
  PURCHASE_ORDER: { prefix: 'PO-', padding: 5 }, JOURNAL: { prefix: 'JE-', padding: 6 }, TRANSACTION: { prefix: 'TXN-', padding: 5 },
  TRANSFER: { prefix: 'TRF-', padding: 5 }, TICKET: { prefix: 'TCK-', padding: 5 }, CONTRACT: { prefix: 'CTR-', padding: 5 },
  QUOTE_REQUEST: { prefix: 'QR-', padding: 5 }, LICENSE_ORDER: { prefix: 'ORD-', padding: 5 }, HOSTING: { prefix: 'HST-', padding: 5 },
};

/**
 * Atomic document numbering. A single `UPDATE ... RETURNING` takes the row lock,
 * so concurrent requests can never be issued the same number. Call it INSIDE the
 * transaction that creates the document so a rollback releases the number too
 * (numbers stay gap-free).
 */
@Injectable()
export class NumberingService {
  async next(db: Db, organizationId: string, key: string, now = new Date()): Promise<string> {
    const d = DEFAULTS[key] ?? { prefix: `${key}-`, padding: 5 };
    await db.$executeRaw`
      INSERT INTO "NumberSequence" ("id","organizationId","key","prefix","padding","nextNumber","updatedAt")
      VALUES (${`seq_${organizationId}_${key}`}, ${organizationId}, ${key}, ${d.prefix}, ${d.padding}, 1, now())
      ON CONFLICT ("organizationId","key") DO NOTHING`;

    const yearKey = String(now.getUTCFullYear());
    const monthKey = `${yearKey}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const rows = await db.$queryRaw<{ prefix: string; suffix: string; padding: number; issued: number }[]>`
      UPDATE "NumberSequence" s SET
        "nextNumber" = CASE
          WHEN s."resetPeriod" = 'NEVER' THEN s."nextNumber" + 1
          -- NULL = the reset period was just switched on for a sequence that is already in use: adopt the current
          -- period and keep counting (restarting would re-issue numbers that already exist).
          WHEN s."lastResetKey" IS NULL OR s."lastResetKey" = (CASE s."resetPeriod" WHEN 'YEARLY' THEN ${yearKey} ELSE ${monthKey} END) THEN s."nextNumber" + 1
          ELSE 2 END,
        "lastResetKey" = CASE s."resetPeriod" WHEN 'NEVER' THEN s."lastResetKey" WHEN 'YEARLY' THEN ${yearKey} ELSE ${monthKey} END,
        "updatedAt" = now()
      WHERE s."organizationId" = ${organizationId} AND s."key" = ${key}
      RETURNING s."prefix", s."suffix", s."padding", (s."nextNumber" - 1) AS issued`;
    const row = rows[0];
    if (!row) throw new Error(`Numbering sequence ${key} unavailable`);
    return `${row.prefix}${String(row.issued).padStart(row.padding, '0')}${row.suffix}`;
  }
}
