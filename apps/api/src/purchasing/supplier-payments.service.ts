import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { D, ZERO } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { dayOf, out } from '../inventory/shared.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { loadSupplier, raw } from './helpers.js';
import type { paymentBody, paymentListQuery } from './purchasing.schemas.js';

type LockedBill = { id: string; status: string; number: string; supplierId: string; total: Prisma.Decimal; balanceDue: Prisma.Decimal; amountPaid: Prisma.Decimal; currencyCode: string };

/**
 * Supplier payments (Payment with direction OUTBOUND + PaymentAllocation.billId). One payment can settle several
 * bills of one supplier. Bills are row-locked in id order (no deadlocks) and the balance is re-read AFTER the lock,
 * so two concurrent payments can never pay a bill twice or overpay it.
 */
@Injectable()
export class SupplierPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
  ) {}

  private async lockBills(tx: Parameters<typeof raw>[0], orgId: string, ids: string[]): Promise<LockedBill[]> {
    const rows = await raw(tx).$queryRaw<LockedBill[]>(Prisma.sql`
      SELECT "id", "status"::text AS status, "number", "supplierId", "total", "balanceDue", "amountPaid", "currencyCode" FROM "Bill"
      WHERE "organizationId" = ${orgId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`);
    if (rows.length !== ids.length) throw notFound('Bill');
    return rows;
  }

  async list(ctx: AuthContext, q: z.infer<typeof paymentListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.PaymentWhereInput = {
      direction: 'OUTBOUND',
      refundOfPaymentId: null,
      ...(q.supplierId ? { contactId: q.supplierId } : {}),
      ...(q.billId ? { allocations: { some: { billId: q.billId } } } : {}),
      ...(q.from || q.to ? { paymentDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.payment.findMany({
        where, orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        include: { contact: { select: { id: true, name: true } }, bankAccount: { select: { id: true, name: true } }, allocations: { select: { billId: true, amount: true } } }, ...skipTake(q),
      }),
      db.payment.count({ where }),
    ]);
    return paged(out(items.map((p) => ({ ...p, paymentDate: dayOf(p.paymentDate) }))), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const p = await db.payment.findFirst({
      where: { id, direction: 'OUTBOUND' },
      include: { contact: { select: { id: true, name: true } }, bankAccount: { select: { id: true, name: true } }, allocations: { include: { bill: { select: { id: true, number: true, supplierInvoiceNumber: true, total: true, balanceDue: true, status: true } } } } },
    });
    if (!p) throw notFound('Payment');
    return out({ ...p, paymentDate: dayOf(p.paymentDate) });
  }

  async pay(ctx: AuthContext, b: z.infer<typeof paymentBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const orgId = ctx.orgId;
    const paymentId = await db.$transaction(async (tx) => {
      if (b.idempotencyKey) await raw(tx).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bill-payment:${orgId}:${b.idempotencyKey}`}))`;
      if (b.idempotencyKey) {
        const existing = await tx.payment.findFirst({ where: { idempotencyKey: b.idempotencyKey }, select: { id: true, contactId: true, direction: true } });
        if (existing) {
          if (existing.direction !== 'OUTBOUND' || existing.contactId !== b.supplierId) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key belongs to a different payment');
          return existing.id;
        }
      }
      const supplier = await loadSupplier(tx, b.supplierId);
      const ids = b.allocations.map((a) => a.billId);
      if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_ALLOCATION', 'Each bill can appear only once per payment');
      const bills = await this.lockBills(tx, orgId, ids);
      const byId = new Map(bills.map((x) => [x.id, x]));
      let total = ZERO;
      for (const a of b.allocations) {
        const bill = byId.get(a.billId)!;
        if (bill.supplierId !== supplier.id) throw badRequest('BILL_SUPPLIER_MISMATCH', `Bill ${bill.number} belongs to a different supplier`);
        if (bill.status !== 'OPEN' && bill.status !== 'PARTIALLY_PAID' && bill.status !== 'OVERDUE') throw conflict('BILL_NOT_PAYABLE', `Bill ${bill.number} is ${bill.status.toLowerCase().replace('_', ' ')} and cannot receive payments`);
        const amount = D(a.amount);
        if (amount.greaterThan(bill.balanceDue)) throw unprocessable('OVERPAYMENT', `Payment ${amount.toFixed(4)} exceeds the balance due ${D(bill.balanceDue).toFixed(4)} on bill ${bill.number}`, { billId: bill.id, balanceDue: D(bill.balanceDue).toFixed(4) });
        total = total.plus(amount);
      }
      const bank = await tx.bankAccount.findFirst({ where: { id: b.bankAccountId } });
      if (!bank) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank account not found');
      if (!bank.isActive) throw badRequest('BANK_ACCOUNT_INACTIVE', 'Bank account is inactive');
      const currencyCode = bills[0]!.currencyCode;
      if (bank.currencyCode !== currencyCode) throw unprocessable('CURRENCY_MISMATCH', `The bank account is in ${bank.currencyCode} but the bills are in ${currencyCode}`);

      const number = await this.numbering.next(tx as never, orgId, 'PAYMENT');
      const date = toDate(b.date ?? todayStr());
      const payment = await tx.payment.create({
        data: {
          number, direction: 'OUTBOUND', contactId: supplier.id, bankAccountId: bank.id, method: b.method, status: 'COMPLETED', paymentDate: date, amount: total, currencyCode,
          reference: b.reference ?? null, notes: b.notes ?? null, idempotencyKey: b.idempotencyKey ?? null, createdById: ctx.userId,
          allocations: { create: b.allocations.map((a) => ({ organizationId: orgId, billId: a.billId, amount: D(a.amount) })) },
        } as never,
        select: { id: true },
      });
      const entry = await this.ledger.post(asLedgerTx(tx), {
        organizationId: orgId, date, memo: `Supplier payment ${number}`, sourceType: 'PAYMENT', sourceId: payment.id, postingKey: `PAYMENT:${payment.id}:POST`, createdById: ctx.userId,
        lines: [{ account: 'ACCOUNTS_PAYABLE', debit: total, contactId: supplier.id, description: `Payment ${number}` }, { account: bank.accountId, credit: total, description: `Payment ${number}` }],
      });
      await tx.payment.update({ where: { id: payment.id }, data: { journalEntryId: entry.id } });
      for (const a of b.allocations) {
        const bill = byId.get(a.billId)!;
        const paid = D(bill.amountPaid).plus(a.amount);
        const balance = D(bill.total).minus(paid);
        await tx.bill.update({ where: { id: bill.id }, data: { amountPaid: paid, balanceDue: balance, status: balance.isZero() ? 'PAID' : 'PARTIALLY_PAID' } });
      }
      return payment.id;
    }, { maxWait: 15_000, timeout: 30_000 });
    return this.get(ctx, paymentId);
  }

  /** Voids a payment by reversing its ledger entry and re-opening the bills it settled. */
  async void(ctx: AuthContext, id: string, reason: string) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const rows = await raw(tx).$queryRaw<{ id: string; status: string }[]>`SELECT "id", "status"::text AS status FROM "Payment" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} AND "direction" = 'OUTBOUND' FOR UPDATE`;
      if (!rows[0]) throw notFound('Payment');
      if (rows[0].status === 'VOID') throw conflict('PAYMENT_VOID', 'This payment is already void');
      const p = await tx.payment.findUniqueOrThrow({ where: { id }, include: { allocations: true } });
      const allocs = p.allocations.filter((a) => a.billId);
      if (!allocs.length) throw badRequest('NOT_A_BILL_PAYMENT', 'Only supplier bill payments can be voided here');
      const bills = await this.lockBills(tx, ctx.orgId, [...new Set(allocs.map((a) => a.billId!))]);
      if (p.journalEntryId) await this.ledger.reverse(asLedgerTx(tx), { organizationId: ctx.orgId, entryId: p.journalEntryId, date: toDate(todayStr()), reason: `Payment ${p.number} voided: ${reason}`, createdById: ctx.userId });
      for (const bill of bills) {
        const back = allocs.filter((a) => a.billId === bill.id).reduce((s, a) => s.plus(a.amount), ZERO);
        const paid = D(bill.amountPaid).minus(back);
        await tx.bill.update({ where: { id: bill.id }, data: { amountPaid: paid, balanceDue: D(bill.total).minus(paid), status: paid.isZero() ? 'OPEN' : 'PARTIALLY_PAID' } });
      }
      await tx.payment.update({ where: { id }, data: { status: 'VOID', notes: p.notes ? `${p.notes}\n[Voided: ${reason}]` : `[Voided: ${reason}]` } });
    }, { maxWait: 15_000, timeout: 30_000 });
    return this.get(ctx, id);
  }
}
