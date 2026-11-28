import type { Prisma } from '@prisma/client';

/**
 * Transaction-scoped advisory lock on an arbitrary key. Concurrent requests carrying the same
 * idempotency key queue up behind each other, so the second one sees the first one's committed
 * result instead of racing it (and instead of tripping a unique-violation that would abort the
 * Postgres transaction). Released automatically at COMMIT/ROLLBACK.
 */
export async function advisoryLock(tx: unknown, key: string): Promise<void> {
  // pg_advisory_xact_lock returns void, which $queryRaw cannot deserialize: SELECT ... INTO nothing via $executeRaw.
  await (tx as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Row lock on a single tenant row; returns false when the row does not exist for that organization. */
export async function lockRow(tx: unknown, table: 'Transaction' | 'FixedAsset' | 'Transfer', id: string, organizationId: string): Promise<boolean> {
  const client = tx as Prisma.TransactionClient;
  const rows =
    table === 'Transaction'
      ? await client.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Transaction" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`
      : table === 'FixedAsset'
        ? await client.$queryRaw<{ id: string }[]>`SELECT "id" FROM "FixedAsset" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`
        : await client.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Transfer" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`;
  return rows.length > 0;
}
