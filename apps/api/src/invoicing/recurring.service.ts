import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake, toDate, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { recurringBody, recurringPatch } from './invoice.schemas.js';
import { InvoicesService } from './invoices.service.js';

const DAY = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Add whole months, clamping to month end (Jan 31 + 1 month = Feb 28/29). */
export function addMonthsClamped(d: Date, months: number): Date {
  const day = d.getUTCDate();
  const r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

export function nextRun(from: Date, frequency: string, interval: number): Date {
  switch (frequency) {
    case 'WEEKLY': return new Date(from.getTime() + 7 * interval * DAY);
    case 'MONTHLY': return addMonthsClamped(from, interval);
    case 'QUARTERLY': return addMonthsClamped(from, 3 * interval);
    case 'SEMI_ANNUALLY': return addMonthsClamped(from, 6 * interval);
    case 'YEARLY': return addMonthsClamped(from, 12 * interval);
    default: throw new Error(`Unknown frequency ${frequency}`);
  }
}

/** A synthetic context for jobs that run without a logged-in user. */
export const systemContext = (orgId: string): AuthContext => ({ orgId, roleKey: 'SYSTEM', permissions: new Set(), modules: new Set(), isPlatformOrg: false });

@Injectable()
export class RecurringService {
  private readonly logger = new Logger('Recurring');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly mail: MailService,
  ) {}

  async create(ctx: AuthContext, dto: z.infer<typeof recurringBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.contact.findFirst({ where: { id: dto.contactId, deletedAt: null }, select: { id: true } }))) throw badRequest('CONTACT_NOT_FOUND', 'Customer not found');
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    await this.invoices.prepareLines(db, dto.lines); // unknown products / tax rates fail now (400), not silently on every scheduled run
    return db.recurringInvoice.create({
      data: { name: dto.name, contactId: dto.contactId, frequency: dto.frequency, intervalCount: dto.intervalCount, startDate: toDate(dto.startDate), endDate: dto.endDate ? toDate(dto.endDate) : undefined, nextRunDate: toDate(dto.startDate), maxOccurrences: dto.maxOccurrences, daysUntilDue: dto.daysUntilDue, autoSend: dto.autoSend, currencyCode: dto.currencyCode ?? org.baseCurrencyCode, notes: dto.notes, terms: dto.terms, createdById: ctx.userId,
        lines: { create: dto.lines.map((l, i) => ({ position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent ?? '0', taxRateId: l.taxRateId })) } } as never,
      include: { lines: true },
    });
  }

  async list(ctx: AuthContext, q: PageQuery) {
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([db.recurringInvoice.findMany({ orderBy: { createdAt: 'desc' }, include: { contact: { select: { id: true, name: true } }, lines: true }, ...skipTake(q) }), db.recurringInvoice.count()]);
    return paged(items, total, q);
  }

  async setStatus(ctx: AuthContext, id: string, status: 'ACTIVE' | 'PAUSED' | 'CANCELLED') {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.recurringInvoice.findUnique({ where: { id } });
    if (!r) throw notFound('Recurring invoice');
    if (r.status === 'COMPLETED' || r.status === 'CANCELLED') throw conflict('RECURRING_FINAL', `A ${r.status.toLowerCase()} schedule cannot be changed`);
    return db.recurringInvoice.update({ where: { id }, data: { status } });
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.recurringInvoice.findUnique({ where: { id }, include: { contact: { select: { id: true, name: true, email: true } }, lines: { orderBy: { position: 'asc' } } } });
    if (!r) throw notFound('Recurring invoice');
    return r;
  }

  async update(ctx: AuthContext, id: string, dto: z.infer<typeof recurringPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      const r = await tx.recurringInvoice.findUnique({ where: { id } });
      if (!r) throw notFound('Recurring invoice');
      if (r.status === 'COMPLETED' || r.status === 'CANCELLED') throw conflict('RECURRING_FINAL', `A ${r.status.toLowerCase()} schedule cannot be changed`);
      const data: Record<string, unknown> = {};
      for (const k of ['name', 'frequency', 'intervalCount', 'maxOccurrences', 'daysUntilDue', 'autoSend', 'notes', 'terms'] as const) if (dto[k] !== undefined) data[k] = dto[k];
      if (dto.nextRunDate) data.nextRunDate = toDate(dto.nextRunDate);
      if (dto.endDate !== undefined) data.endDate = dto.endDate ? toDate(dto.endDate) : null;
      const next = (data.nextRunDate as Date | undefined) ?? r.nextRunDate;
      const end = dto.endDate === undefined ? r.endDate : data.endDate as Date | null;
      if (end && end < next) throw badRequest('INVALID_END_DATE', 'The end date cannot be before the next run date');
      if (dto.lines) {
        await this.invoices.prepareLines(tx, dto.lines);
        await tx.recurringInvoiceLine.deleteMany({ where: { recurringInvoiceId: id } });
        await tx.recurringInvoiceLine.createMany({ data: dto.lines.map((l, i) => ({ recurringInvoiceId: id, position: i + 1, productId: l.productId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent ?? '0', taxRateId: l.taxRateId })) as never });
      }
      await tx.recurringInvoice.update({ where: { id }, data });
    });
    return this.get(ctx, id);
  }

  /** Invoices generated by one schedule, newest first. */
  async history(ctx: AuthContext, id: string, q: PageQuery) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.recurringInvoice.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Recurring invoice');
    const where = { recurringInvoiceId: id };
    const [items, total] = await Promise.all([
      db.invoice.findMany({ where, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }], select: { id: true, number: true, status: true, issueDate: true, dueDate: true, total: true, balanceDue: true, currencyCode: true }, ...skipTake(q) }),
      db.invoice.count({ where }),
    ]);
    return paged(items, total, q);
  }

  /** "Run now": generates the next occurrence immediately (issue date today if it was not due yet). Safe to repeat: deterministic reference + advisory lock. */
  async runNow(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const r = await db.recurringInvoice.findUnique({ where: { id }, select: { status: true } });
    if (!r) throw notFound('Recurring invoice');
    if (r.status !== 'ACTIVE') throw conflict('RECURRING_NOT_ACTIVE', 'Only an active schedule can be run; resume it first');
    const generated = await this.runOne(ctx.orgId, id, toDate(ymd(new Date())), true);
    return { generated, schedule: await this.get(ctx, id) };
  }

  /**
   * Scheduler entry point. Generates every invoice that is due, exactly once, even
   * with several workers or after a crash: a per-schedule advisory lock serializes
   * runs, and each generated invoice carries a deterministic reference
   * (REC:<id>:<runDate>) that is checked before creating.
   */
  async runDue(now = new Date()): Promise<{ checked: number; generated: number; failed: number }> {
    const today = toDate(ymd(now));
    const due = await this.prisma.recurringInvoice.findMany({ where: { status: 'ACTIVE', nextRunDate: { lte: today } }, select: { id: true, organizationId: true } });
    let generated = 0;
    let failed = 0;
    for (const r of due) {
      try {
        generated += await this.runOne(r.organizationId, r.id, today);
      } catch (e) {
        failed++;
        this.logger.error(`recurring ${r.id} failed: ${(e as Error).message}`);
      }
    }
    return { checked: due.length, generated, failed };
  }

  private async runOne(orgId: string, id: string, today: Date, force = false): Promise<number> {
    let made = 0;
    // Catch up missed periods one run at a time (bounded to avoid runaway loops). `force` runs exactly one occurrence even if it is not due yet.
    for (let guard = 0; guard < (force ? 1 : 24); guard++) {
      const lockTaken = await this.prisma.$transaction(async (tx) => {
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`recurring:${id}`})) AS locked`;
        if (!lock?.locked) return false;
        const db = this.prisma.tenant(orgId);
        const r = await db.recurringInvoice.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
        if (!r || r.status !== 'ACTIVE' || (!force && r.nextRunDate > today)) return false;
        if (r.endDate && r.nextRunDate > r.endDate) {
          await db.recurringInvoice.update({ where: { id }, data: { status: 'COMPLETED' } });
          return false;
        }
        const runDate = r.nextRunDate;
        const reference = `REC:${id}:${ymd(runDate)}`;
        const issueOn = runDate > today ? today : runDate;
        const ctx = systemContext(orgId);
        let invoice = await db.invoice.findFirst({ where: { recurringInvoiceId: id, reference }, select: { id: true, status: true } });
        if (!invoice) {
          const created = await this.invoices.create(ctx, {
            contactId: r.contactId, issueDate: ymd(issueOn), dueDate: ymd(new Date(issueOn.getTime() + r.daysUntilDue * DAY)), currencyCode: r.currencyCode, reference, notes: r.notes ?? undefined, terms: r.terms ?? undefined, shippingAmount: '0', issue: false,
            lines: r.lines.map((l) => ({ productId: l.productId ?? undefined, description: l.description, quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString(), discountPercent: l.discountPercent.toString(), taxRateId: l.taxRateId ?? undefined })),
          }, { source: 'RECURRING', recurringInvoiceId: id });
          invoice = { id: created.id, status: 'DRAFT' };
          made++;
        }
        if (r.autoSend && invoice.status === 'DRAFT') await this.invoices.send(ctx, invoice.id);
        else if (invoice.status === 'DRAFT') await this.invoices.issue(ctx, invoice.id);

        const count = r.occurrenceCount + 1;
        const next = nextRun(runDate, r.frequency, r.intervalCount);
        const done = (r.maxOccurrences && count >= r.maxOccurrences) || (r.endDate && next > r.endDate);
        await db.recurringInvoice.update({ where: { id }, data: { occurrenceCount: count, lastRunAt: new Date(), nextRunDate: next, status: done ? 'COMPLETED' : 'ACTIVE' } });
        return !done;
      }, { timeout: 60_000 });
      if (!lockTaken) break;
    }
    return made;
  }
}

@Injectable()
export class DunningService {
  private readonly logger = new Logger('Dunning');
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Flip unpaid invoices past their due date to OVERDUE (all organizations). */
  async markOverdue(now = new Date()): Promise<number> {
    const today = toDate(ymd(now));
    const r = await this.prisma.invoice.updateMany({ where: { status: { in: ['SENT', 'VIEWED', 'PARTIALLY_PAID'] }, dueDate: { lt: today }, balanceDue: { gt: 0 } }, data: { status: 'OVERDUE' } });
    return r.count;
  }

  /**
   * Send due payment reminders. A PaymentReminderLog row (UNIQUE per invoice, rule,
   * sequence) is written BEFORE sending, so re-running the job - or two workers
   * racing - can never email the same reminder twice.
   */
  async sendReminders(now = new Date()): Promise<{ considered: number; sent: number }> {
    const today = toDate(ymd(now));
    const rules = await this.prisma.paymentReminderRule.findMany({ where: { isActive: true, channel: 'EMAIL' } });
    let considered = 0;
    let sent = 0;
    for (const rule of rules) {
      const invoices = await this.prisma.invoice.findMany({
        where: { organizationId: rule.organizationId, status: { in: ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] }, balanceDue: { gt: 0 } },
        include: { contact: { select: { name: true, email: true, preferredLocale: true } }, payLinks: { where: { revokedAt: null }, take: 1, select: { token: true } }, organization: { select: { name: true, defaultLocale: true } } },
      });
      for (const inv of invoices) {
        if (!inv.contact.email) continue;
        const dayDiff = Math.round((today.getTime() - inv.dueDate.getTime()) / DAY); // >0 = days overdue
        const last = await this.prisma.paymentReminderLog.findFirst({ where: { invoiceId: inv.id, ruleId: rule.id }, orderBy: { sequence: 'desc' } });
        const sequence = (last?.sequence ?? 0) + 1;
        if (sequence > rule.maxRepeats) continue;
        if (last) {
          // Repeat reminders only when the configured gap since the previous one has passed.
          if (!rule.repeatEveryDays || now.getTime() - last.sentAt.getTime() < rule.repeatEveryDays * DAY) continue;
        } else {
          const firstAt = rule.trigger === 'BEFORE_DUE' ? -rule.offsetDays : rule.trigger === 'ON_DUE' ? 0 : rule.offsetDays;
          // Before/on-due reminders fire on their day (1 day of grace if a daily run was missed); after-due fire once overdue enough.
          if (dayDiff < firstAt || (rule.trigger !== 'AFTER_DUE' && dayDiff > firstAt + 1)) continue;
        }
        considered++;
        try {
          await this.prisma.paymentReminderLog.create({ data: { invoiceId: inv.id, ruleId: rule.id, sequence, channel: 'EMAIL' } });
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
          throw e;
        }
        const token = inv.payLinks[0]?.token;
        await this.mail.enqueue({
          organizationId: inv.organizationId, to: inv.contact.email, templateKey: 'invoice.reminder', locale: inv.contact.preferredLocale ?? inv.organization.defaultLocale, entityType: 'Invoice', entityId: inv.id,
          vars: { contact: { name: inv.contact.name }, org: { name: inv.organization.name }, invoice: { number: inv.number, balanceDue: inv.balanceDue.toFixed(2), dueStatus: dayDiff > 0 ? `${dayDiff} days overdue` : dayDiff === 0 ? 'due today' : `due in ${-dayDiff} days`, payUrl: token ? `${this.env.APP_URL}/pay/${token}` : '' } },
        });
        await this.prisma.invoice.update({ where: { id: inv.id }, data: { lastReminderAt: new Date(), remindersSent: { increment: 1 } } });
        sent++;
      }
    }
    this.logger.log(`reminders: considered ${considered}, sent ${sent}`);
    return { considered, sent };
  }
}
