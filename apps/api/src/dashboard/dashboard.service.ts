import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { D, ZERO, type Dec } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';

const fmt = (d: Prisma.Decimal.Value) => D(d).toFixed(4);

/** Permission AND module check for one section (the same rule the guards apply per route). */
export function allowed(ctx: AuthContext, permission: PermissionKey): boolean {
  if (!ctx.permissions.has(permission)) return false;
  const mod = moduleOfPermission(permission);
  return mod === 'CORE' || ctx.modules.has(mod);
}

/** Today's calendar date (YYYY-MM-DD) in an IANA timezone. */
export function todayIn(tz: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;
function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + delta;
  return monthKey(Math.floor(idx / 12), (idx % 12) + 1);
}
const pctChange = (current: Dec, previous: Dec): number | null => (previous.isZero() ? null : Number(current.minus(previous).dividedBy(previous.abs()).times(100).toFixed(1)));

const OPEN_INVOICE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as const;
const OPEN_BILL = ['OPEN', 'PARTIALLY_PAID', 'OVERDUE'] as const;
const OPEN_TICKET = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD'] as const;

/**
 * Executive dashboard. Ledger figures (revenue, expenses, cash, AR/AP) are derived from the journal,
 * the single source of truth, so they always agree with the reports. Each section is included only
 * when the caller holds the matching permission (and the module is enabled); a missing section is
 * absent from the response, never a zero, so the UI can tell "not allowed" from "no data".
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(ctx: AuthContext) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true, baseCurrencyCode: true, fiscalYearStartMonth: true } });
    const today = todayIn(org.timezone);
    const thisMonth = today.slice(0, 7);
    const prevMonth = shiftMonth(thisMonth, -1);
    const firstMonth = shiftMonth(thisMonth, -11);
    const [ty, tm] = thisMonth.split('-').map(Number) as [number, number];
    const fyStartYear = tm >= org.fiscalYearStartMonth ? ty : ty - 1;
    const fyStartKey = monthKey(fyStartYear, org.fiscalYearStartMonth);
    const queryStartKey = fyStartKey < firstMonth ? fyStartKey : firstMonth;
    const fyStart = `${fyStartKey}-01`;
    const db = this.prisma.tenant(ctx.orgId);

    const out: Record<string, unknown> = { asOf: today, currency: org.baseCurrencyCode, fiscalYearStart: fyStart };

    const jobs: Promise<void>[] = [];

    if (allowed(ctx, 'report:read')) {
      jobs.push(
        (async () => {
          const rows = await this.prisma.$queryRaw<{ month: string; type: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>(Prisma.sql`
            SELECT to_char(e."entryDate", 'YYYY-MM') AS month, a."type"::text AS type, SUM(l."debit") AS debit, SUM(l."credit") AS credit
            FROM "JournalLine" l
            JOIN "JournalEntry" e ON e."id" = l."entryId"
            JOIN "Account" a ON a."id" = l."accountId"
            WHERE l."organizationId" = ${ctx.orgId} AND a."type"::text IN ('REVENUE', 'EXPENSE')
              AND e."entryDate" >= ${`${queryStartKey}-01`}::date AND e."entryDate" <= ${today}::date
            GROUP BY 1, 2`);
          const byMonth = new Map<string, { revenue: Dec; expenses: Dec }>();
          for (const r of rows) {
            const m = byMonth.get(r.month) ?? { revenue: ZERO, expenses: ZERO };
            if (r.type === 'REVENUE') m.revenue = m.revenue.plus(D(r.credit).minus(r.debit));
            else m.expenses = m.expenses.plus(D(r.debit).minus(r.credit));
            byMonth.set(r.month, m);
          }
          const get = (k: string) => byMonth.get(k) ?? { revenue: ZERO, expenses: ZERO };
          let revenueYtd = ZERO;
          let expensesYtd = ZERO;
          for (const [k, v] of byMonth) {
            if (k >= fyStartKey) {
              revenueYtd = revenueYtd.plus(v.revenue);
              expensesYtd = expensesYtd.plus(v.expenses);
            }
          }
          const cur = get(thisMonth);
          const prev = get(prevMonth);
          const balances = await this.prisma.$queryRaw<{ key: string; net: Prisma.Decimal }[]>(Prisma.sql`
            SELECT k.key, COALESCE(SUM(t.net), 0) AS net
            FROM (
              SELECT a."id", 'CASH' AS key FROM "Account" a JOIN "BankAccount" b ON b."accountId" = a."id" WHERE a."organizationId" = ${ctx.orgId} AND b."isActive"
              UNION ALL
              SELECT a."id", a."systemKey"::text FROM "Account" a WHERE a."organizationId" = ${ctx.orgId} AND a."systemKey"::text IN ('ACCOUNTS_RECEIVABLE', 'ACCOUNTS_PAYABLE')
            ) k
            LEFT JOIN (
              SELECT l."accountId", SUM(l."debit" - l."credit") AS net
              FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
              WHERE l."organizationId" = ${ctx.orgId} AND e."entryDate" <= ${today}::date
              GROUP BY l."accountId"
            ) t ON t."accountId" = k."id"
            GROUP BY k.key`);
          const bal = (key: string) => D(balances.find((b) => b.key === key)?.net ?? 0);
          out.finance = {
            revenueMtd: fmt(cur.revenue), revenuePrevMonth: fmt(prev.revenue), revenueChangePct: pctChange(cur.revenue, prev.revenue),
            expensesMtd: fmt(cur.expenses), expensesPrevMonth: fmt(prev.expenses), expensesChangePct: pctChange(cur.expenses, prev.expenses),
            netProfitMtd: fmt(cur.revenue.minus(cur.expenses)),
            revenueYtd: fmt(revenueYtd), expensesYtd: fmt(expensesYtd), netProfitYtd: fmt(revenueYtd.minus(expensesYtd)),
            cashBalance: fmt(bal('CASH')),
            accountsReceivable: fmt(bal('ACCOUNTS_RECEIVABLE')),
            accountsPayable: fmt(bal('ACCOUNTS_PAYABLE').negated()),
          };
          out.series = Array.from({ length: 12 }, (_, i) => {
            const k = shiftMonth(firstMonth, i);
            const v = get(k);
            return { month: k, revenue: fmt(v.revenue), expenses: fmt(v.expenses), profit: fmt(v.revenue.minus(v.expenses)) };
          });
        })(),
      );
    }

    if (allowed(ctx, 'invoice:read')) {
      jobs.push(
        (async () => {
          const todayDate = new Date(`${today}T00:00:00.000Z`);
          const [open, overdue, top] = await Promise.all([
            db.invoice.aggregate({ where: { status: { in: [...OPEN_INVOICE] }, balanceDue: { gt: 0 } }, _sum: { balanceDue: true }, _count: true }),
            db.invoice.aggregate({ where: { status: { in: [...OPEN_INVOICE] }, balanceDue: { gt: 0 }, dueDate: { lt: todayDate } }, _sum: { balanceDue: true }, _count: true }),
            db.invoice.groupBy({ by: ['contactId'], where: { status: { notIn: ['DRAFT', 'VOID'] }, issueDate: { gte: new Date(`${fyStart}T00:00:00.000Z`) } }, _sum: { total: true }, orderBy: { _sum: { total: 'desc' } }, take: 5 }),
          ]);
          out.invoices = { outstanding: fmt(open._sum.balanceDue ?? 0), outstandingCount: open._count, overdue: fmt(overdue._sum.balanceDue ?? 0), overdueCount: overdue._count };
          const contacts = await db.contact.findMany({ where: { id: { in: top.map((t) => t.contactId) } }, select: { id: true, name: true } });
          out.topCustomers = top.map((t) => ({ contactId: t.contactId, name: contacts.find((c) => c.id === t.contactId)?.name ?? '-', amount: fmt(t._sum.total ?? 0) }));
        })(),
      );
    }

    if (allowed(ctx, 'bill:read')) {
      jobs.push(
        (async () => {
          const todayDate = new Date(`${today}T00:00:00.000Z`);
          const [open, overdue] = await Promise.all([
            db.bill.aggregate({ where: { status: { in: [...OPEN_BILL] }, balanceDue: { gt: 0 } }, _sum: { balanceDue: true }, _count: true }),
            db.bill.aggregate({ where: { status: { in: [...OPEN_BILL] }, balanceDue: { gt: 0 }, dueDate: { lt: todayDate } }, _sum: { balanceDue: true }, _count: true }),
          ]);
          out.bills = { outstanding: fmt(open._sum.balanceDue ?? 0), outstandingCount: open._count, overdue: fmt(overdue._sum.balanceDue ?? 0), overdueCount: overdue._count };
        })(),
      );
    }

    if (allowed(ctx, 'lead:read')) {
      jobs.push(
        (async () => {
          const [stages, groups] = await Promise.all([
            db.leadStage.findMany({ where: { type: 'OPEN' }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, probability: true } }),
            db.lead.groupBy({ by: ['stageId'], where: { status: 'OPEN' }, _count: true, _sum: { expectedValue: true } }),
          ]);
          out.pipeline = stages.map((s) => {
            const g = groups.find((x) => x.stageId === s.id);
            const value = D(g?._sum.expectedValue ?? 0);
            return { stageId: s.id, name: s.name, probability: s.probability, count: g?._count ?? 0, value: fmt(value), weighted: fmt(value.times(s.probability).dividedBy(100)) };
          });
        })(),
      );
    }

    if (allowed(ctx, 'ticket:read')) {
      jobs.push(
        (async () => {
          const base = { status: { in: [...OPEN_TICKET] } };
          const [open, urgent, breached, unassigned] = await Promise.all([
            db.ticket.count({ where: base }),
            db.ticket.count({ where: { ...base, priority: { in: ['HIGH', 'URGENT'] } } }),
            db.ticket.count({ where: { ...base, slaBreached: true } }),
            db.ticket.count({ where: { ...base, assigneeId: null } }),
          ]);
          out.tickets = { open, urgent, slaBreached: breached, unassigned };
        })(),
      );
    }

    if (allowed(ctx, 'stock:read')) {
      jobs.push(
        (async () => {
          const rows = await this.prisma.$queryRaw<{ id: string; name: string; sku: string; quantity: Prisma.Decimal; reorder: Prisma.Decimal }[]>(Prisma.sql`
            SELECT p."id", p."name", p."sku", COALESCE(SUM(s."quantity"), 0) AS quantity, p."reorderLevel" AS reorder
            FROM "Product" p LEFT JOIN "StockLevel" s ON s."productId" = p."id"
            WHERE p."organizationId" = ${ctx.orgId} AND p."trackInventory" AND p."isActive" AND p."deletedAt" IS NULL AND p."reorderLevel" IS NOT NULL
            GROUP BY p."id"
            HAVING COALESCE(SUM(s."quantity"), 0) <= p."reorderLevel"
            ORDER BY (COALESCE(SUM(s."quantity"), 0) - p."reorderLevel") ASC, p."name" ASC
            LIMIT 8`);
          out.lowStock = rows.map((r) => ({ productId: r.id, name: r.name, sku: r.sku, quantity: fmt(r.quantity), reorderLevel: fmt(r.reorder) }));
        })(),
      );
    }

    if (allowed(ctx, 'activity_log:read')) {
      jobs.push(
        (async () => {
          const rows = await db.activityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, action: true, entityType: true, entityId: true, userId: true, createdAt: true } });
          const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
          out.activity = rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entityType, entityId: r.entityId, at: r.createdAt.toISOString(), user: users.find((u) => u.id === r.userId)?.name ?? null }));
        })(),
      );
    }

    await Promise.all(jobs);
    return out;
  }
}
