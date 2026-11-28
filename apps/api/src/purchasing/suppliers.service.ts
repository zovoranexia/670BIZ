import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { paged, skipTake, toDate, todayStr } from '../common/pagination.js';
import { allowed, dayOf, out } from '../inventory/shared.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { supplierListQuery } from './purchasing.schemas.js';

const OPEN = ['OPEN', 'PARTIALLY_PAID', 'OVERDUE'] as const;

/** Supplier-focused views over Contacts (isSupplier = true). Creating and editing suppliers stays in /crm/suppliers. */
@Injectable()
export class SuppliersService {
  constructor(private readonly prisma: PrismaService) {}

  private async balances(ctx: AuthContext, supplierIds: string[]) {
    const db = this.prisma.tenant(ctx.orgId);
    const today = toDate(todayStr());
    const [open, overdue] = await Promise.all([
      db.bill.groupBy({ by: ['supplierId'], where: { supplierId: { in: supplierIds }, status: { in: [...OPEN] } }, _sum: { balanceDue: true }, _count: true }),
      db.bill.groupBy({ by: ['supplierId'], where: { supplierId: { in: supplierIds }, status: { in: [...OPEN] }, dueDate: { lt: today } }, _sum: { balanceDue: true } }),
    ]);
    const o = new Map(open.map((r) => [r.supplierId, r]));
    const v = new Map(overdue.map((r) => [r.supplierId, r]));
    return (id: string) => ({ balanceOwed: D(o.get(id)?._sum.balanceDue ?? 0), overdue: D(v.get(id)?._sum.balanceDue ?? 0), openBills: o.get(id)?._count ?? 0 });
  }

  async list(ctx: AuthContext, q: z.infer<typeof supplierListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.ContactWhereInput[] = [{ isSupplier: true, deletedAt: null }];
    if (q.status) and.push({ status: q.status });
    if (q.owing) and.push({ id: { in: (await db.bill.groupBy({ by: ['supplierId'], where: { status: { in: [...OPEN] }, balanceDue: { gt: 0 } } })).map((r) => r.supplierId) } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { email: contains }, { code: contains }, { phone: contains }, { mobile: contains }] });
    }
    const where = { AND: and };
    const [rows, total] = await Promise.all([
      db.contact.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, code: true, name: true, email: true, phone: true, mobile: true, status: true, paymentTermsDays: true, currencyCode: true, isCustomer: true }, ...skipTake(q) }),
      db.contact.count({ where }),
    ]);
    const bal = allowed(ctx, 'bill:read') && rows.length ? await this.balances(ctx, rows.map((r) => r.id)) : null;
    return paged(out(rows.map((r) => ({ ...r, ...(bal ? bal(r.id) : { balanceOwed: null, overdue: null, openBills: null }) }))), total, q);
  }

  /** Supplier profile with the sections the caller may read: bills, purchase orders, payments and the balance owed. */
  async summary(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const supplier = await db.contact.findFirst({
      where: { id, isSupplier: true, deletedAt: null },
      select: { id: true, code: true, name: true, type: true, email: true, phone: true, mobile: true, website: true, taxId: true, status: true, paymentTermsDays: true, currencyCode: true, isCustomer: true, tags: true, addresses: { orderBy: [{ isDefault: 'desc' }, { type: 'asc' }], select: { id: true, type: true, line1: true, line2: true, city: true, state: true, postalCode: true, country: true, isDefault: true } } },
    });
    if (!supplier) throw notFound('Supplier');
    const result: Record<string, unknown> = { supplier };
    if (allowed(ctx, 'bill:read')) {
      const bal = (await this.balances(ctx, [id]))(id);
      const [bills, payments, totals] = await Promise.all([
        db.bill.findMany({ where: { supplierId: id }, orderBy: [{ billDate: 'desc' }, { createdAt: 'desc' }], take: 10, select: { id: true, number: true, supplierInvoiceNumber: true, status: true, billDate: true, dueDate: true, total: true, balanceDue: true, currencyCode: true } }),
        db.payment.findMany({ where: { contactId: id, direction: 'OUTBOUND', refundOfPaymentId: null }, orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }], take: 10, select: { id: true, number: true, method: true, status: true, paymentDate: true, amount: true, reference: true, currencyCode: true } }),
        db.bill.aggregate({ where: { supplierId: id, status: { notIn: ['DRAFT', 'VOID'] } }, _sum: { total: true, amountPaid: true } }),
      ]);
      const today = todayStr();
      result.balanceOwed = bal.balanceOwed;
      result.overdue = bal.overdue;
      result.openBills = bal.openBills;
      result.totalBilled = D(totals._sum.total ?? 0);
      result.totalPaid = D(totals._sum.amountPaid ?? 0);
      result.bills = bills.map((b) => ({ ...b, billDate: dayOf(b.billDate), dueDate: dayOf(b.dueDate), effectiveStatus: (b.status === 'OPEN' || b.status === 'PARTIALLY_PAID') && dayOf(b.dueDate)! < today ? 'OVERDUE' : b.status }));
      result.payments = payments.map((p) => ({ ...p, paymentDate: dayOf(p.paymentDate) }));
    }
    if (allowed(ctx, 'purchase_order:read')) {
      const orders = await db.purchaseOrder.findMany({ where: { supplierId: id }, orderBy: [{ orderDate: 'desc' }, { number: 'desc' }], take: 10, select: { id: true, number: true, status: true, orderDate: true, expectedDate: true, total: true, currencyCode: true } });
      result.orders = orders.map((o) => ({ ...o, orderDate: dayOf(o.orderDate), expectedDate: dayOf(o.expectedDate) }));
    }
    if (result.balanceOwed === undefined) result.balanceOwed = null;
    return out(result);
  }
}
