import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { conflict, unprocessable } from '../common/errors.js';
import { computeTotals, D, r4, ZERO, type Dec } from '../common/money.js';
import { toDate } from '../common/pagination.js';
import { addDays, InvoicesService } from '../invoicing/invoices.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { todayIn } from './tz.js';
import { LOCKED_TX } from './time.service.js';
import { advisoryLock, assertContact, hoursOf, loadProject, orgTimeZone, type Db } from './work-common.js';
import type { billTimeBody, unbilledQuery } from './work.schemas.js';

interface Eligible {
  id: string;
  userId: string;
  taskId: string | null;
  durationMinutes: number;
  hourlyRate: Prisma.Decimal | null;
}

/**
 * "Create invoice from unbilled time". Eligible = APPROVED + billable + not yet linked to an invoice line.
 * The whole operation (draft invoice + entry -> BILLED links) is ONE transaction guarded by a per-project advisory
 * lock, and the final status flip is a guarded `UPDATE ... WHERE status = APPROVED AND invoiceLineId IS NULL`, so an
 * entry can never be billed twice (double-submit and concurrent requests find nothing left to bill).
 */
@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly crypto: CryptoService,
  ) {}

  private eligibleWhere(projectId: string, q: { from?: string; to?: string; entryIds?: string[] }): Prisma.TimeEntryWhereInput {
    return {
      projectId,
      status: 'APPROVED',
      isBillable: true,
      invoiceLineId: null,
      ...(q.entryIds ? { id: { in: q.entryIds } } : {}),
      ...(q.from || q.to ? { workDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
    };
  }

  private async rates(db: Db, projectId: string) {
    const p = await db.project.findFirstOrThrow({ where: { id: projectId }, select: { hourlyRate: true, members: { select: { userId: true, hourlyRate: true } } } });
    const memberRate = new Map(p.members.map((m) => [m.userId, m.hourlyRate]));
    return (e: Eligible): Prisma.Decimal | null => e.hourlyRate ?? memberRate.get(e.userId) ?? p.hourlyRate ?? null;
  }

  /** What would be billed right now (read-only preview for the UI). */
  async unbilled(ctx: AuthContext, projectId: string, q: z.infer<typeof unbilledQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const project = await loadProject(db, projectId);
    const [entries, rateOf, pending] = await Promise.all([
      db.timeEntry.findMany({ where: this.eligibleWhere(projectId, q), select: { id: true, userId: true, taskId: true, durationMinutes: true, hourlyRate: true } }),
      this.rates(db, projectId),
      db.timeEntry.aggregate({ where: { projectId, isBillable: true, status: { in: ['DRAFT', 'SUBMITTED'] } }, _sum: { durationMinutes: true } }),
    ]);
    let amount: Dec = ZERO;
    let missing = 0;
    for (const e of entries) {
      const rate = rateOf(e);
      if (rate === null) missing++;
      else amount = amount.plus(D(e.durationMinutes).times(rate).dividedBy(60));
    }
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    return {
      projectId,
      billingType: project.billingType,
      currencyCode: project.currencyCode ?? org.baseCurrencyCode,
      entryCount: entries.length,
      minutes: entries.reduce((s, e) => s + e.durationMinutes, 0),
      estimatedAmount: r4(amount).toFixed(4),
      missingRateCount: missing,
      pendingApprovalMinutes: pending._sum.durationMinutes ?? 0,
    };
  }

  async billTime(ctx: AuthContext, projectId: string, b: z.infer<typeof billTimeBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    const project = await loadProject(db, projectId);
    if (project.billingType !== 'TIME_AND_MATERIAL') throw unprocessable('PROJECT_NOT_TIME_AND_MATERIAL', 'Only time-and-material projects can be billed from time entries');
    if (!project.contactId) throw unprocessable('PROJECT_NO_CUSTOMER', 'Assign a customer to the project before invoicing time');
    if (b.from && b.to && b.to < b.from) throw unprocessable('INVALID_PERIOD', 'The period end is before its start');
    const contact = await assertContact(db, project.contactId);
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true, defaultPaymentTermsDays: true, timezone: true } });
    const currency = project.currencyCode ?? contact.currencyCode ?? org.baseCurrencyCode;
    if (currency !== org.baseCurrencyCode) throw unprocessable('FX_NOT_ENABLED', `Documents are posted in the base currency (${org.baseCurrencyCode}); multi-currency posting is not enabled yet`);
    const tz = org.timezone || (await orgTimeZone(db, ctx.orgId));

    const result = await db.$transaction(async (tx) => {
      await advisoryLock(tx, `bill-time:${ctx.orgId}:${projectId}`);
      const entries = await tx.timeEntry.findMany({
        where: this.eligibleWhere(projectId, b),
        orderBy: [{ workDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, taskId: true, durationMinutes: true, hourlyRate: true },
      });
      if (b.entryIds && entries.length !== new Set(b.entryIds).size) {
        const ok = new Set(entries.map((e) => e.id));
        throw unprocessable('ENTRIES_NOT_BILLABLE', 'Some entries are not approved, not billable or already invoiced', { entryIds: b.entryIds.filter((i) => !ok.has(i)) });
      }
      if (!entries.length) throw conflict('NOTHING_TO_BILL', 'There is no approved, unbilled time to invoice');

      const rateOf = await this.rates(tx, projectId);
      const groups = new Map<string, { taskId: string | null; rate: Dec; minutes: number; ids: string[] }>();
      const missing: string[] = [];
      for (const e of entries) {
        const rate = rateOf(e);
        if (rate === null) {
          missing.push(e.id);
          continue;
        }
        const key = `${e.taskId ?? ''}|${D(rate).toFixed(4)}`;
        const g = groups.get(key) ?? { taskId: e.taskId, rate: D(rate), minutes: 0, ids: [] };
        g.minutes += e.durationMinutes;
        g.ids.push(e.id);
        groups.set(key, g);
      }
      if (missing.length) throw unprocessable('RATE_MISSING', 'Some entries have no hourly rate. Set a project or member rate first.', { entryIds: missing });

      const taskIds = [...new Set([...groups.values()].map((g) => g.taskId).filter((x): x is string => !!x))];
      const tasks = taskIds.length ? await tx.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, title: true } }) : [];
      const list = [...groups.values()];
      const prepared = await this.invoices.prepareLines(
        tx,
        list.map((g) => ({
          description: `${project.name}: ${tasks.find((t) => t.id === g.taskId)?.title ?? 'Project work'}`.slice(0, 500),
          quantity: hoursOf(g.minutes).toFixed(4),
          unit: 'h',
          unitPrice: g.rate.toFixed(4),
          discountPercent: '0',
          taxRateId: b.taxRateId,
        })),
      );
      const totals = computeTotals(prepared);
      const issueDate = toDate(b.issueDate ?? todayIn(tz));
      const dueDate = b.dueDate ? toDate(b.dueDate) : addDays(issueDate, contact.paymentTermsDays ?? org.defaultPaymentTermsDays);
      if (dueDate < issueDate) throw unprocessable('INVALID_DUE_DATE', 'Due date cannot be before the issue date');

      const invoice = await tx.invoice.create({
        data: {
          organizationId: ctx.orgId, number: `DRAFT-${this.crypto.token(9)}`, contactId: contact.id, projectId, status: 'DRAFT', source: 'PROJECT_BILLING', issueDate, dueDate, currencyCode: currency,
          reference: b.reference ?? project.code, notes: b.notes, shippingAmount: ZERO, ...totals, balanceDue: totals.total, createdById: ctx.userId ?? null,
          lines: {
            create: prepared.map((l, i) => ({
              position: i + 1, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxRateId: l.taxRateId, taxPercent: l.taxPercent,
              lineSubtotal: l.lineSubtotal, lineDiscount: l.lineDiscount, lineTax: l.lineTax, lineTotal: l.lineTotal,
            })),
          },
        } as never,
        include: { lines: { orderBy: { position: 'asc' } } },
      });

      let billed = 0;
      for (const [i, g] of list.entries()) {
        const line = invoice.lines[i]!;
        const res = await tx.timeEntry.updateMany({ where: { id: { in: g.ids }, status: 'APPROVED', invoiceLineId: null }, data: { status: 'BILLED', invoiceLineId: line.id, hourlyRate: g.rate } });
        if (res.count !== g.ids.length) throw conflict('TIME_ALREADY_BILLED', 'Some time entries were billed by another request; nothing was invoiced');
        billed += res.count;
      }
      return { invoiceId: invoice.id, entries: billed, minutes: list.reduce((s, g) => s + g.minutes, 0) };
    }, LOCKED_TX);

    const invoice = await this.invoices.get(ctx, result.invoiceId);
    return { ...invoice, billed: { entries: result.entries, minutes: result.minutes } };
  }
}
