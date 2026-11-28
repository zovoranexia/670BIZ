import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CryptoService } from '../common/crypto.service.js';
import { conflict, notFound } from '../common/errors.js';
import { D, ZERO, sum } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { toDate, todayStr } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { DomainEvents } from '../events/domain-events.js';
import { addMonthsClamped, nextRun } from '../invoicing/recurring.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import { LicensesService } from './licenses.service.js';
import { parseMeta } from './licensing.util.js';

export interface ProvisionOutcome {
  status: 'provisioned' | 'already_provisioned' | 'skipped';
  orderId: string;
  licenseId?: string;
  subscriptionId?: string;
  projectId?: string;
}

interface Effects {
  license?: { id: string; key: string; planKey: string; updatesUntil: Date; supportUntil: Date; maxInstallations: number; renewal: boolean };
  subscription?: { id: string; number: string; projectCode: string };
  contact: { id: string; name: string; email: string | null; locale: string | null };
  orderNumber: string;
}

/**
 * Turns a PAID order into what the customer bought. Triggered by the `invoice.paid`
 * domain event (which every payment path funnels through) and re-runnable by staff.
 *
 * Idempotency: the order row is locked FOR UPDATE and `provisionedAt` is the commit
 * marker, so the same event delivered twice (or a staff retry racing the event)
 * creates exactly one License / HostingSubscription. A failure never propagates to the
 * payment that triggered it: it is logged and written to JobLog for a staff retry.
 */
@Injectable()
export class ProvisioningService implements OnModuleInit {
  private readonly logger = new Logger('Provisioning');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly events: DomainEvents,
    private readonly crypto: CryptoService,
    private readonly numbering: NumberingService,
    private readonly mail: MailService,
    private readonly webhooks: WebhookDispatcher,
    private readonly licenses: LicensesService,
  ) {}

  onModuleInit() {
    this.events.on('invoice.paid', (p) => this.onInvoicePaid(p));
  }

  async onInvoicePaid(p: { organizationId: string; invoiceId: string; paymentId?: string }): Promise<void> {
    const started = Date.now();
    try {
      const db = this.prisma.tenant(p.organizationId);
      const order = await db.licenseOrder.findFirst({ where: { invoiceId: p.invoiceId }, select: { id: true } });
      if (!order) {
        await this.onRecurringInvoicePaid(p.organizationId, p.invoiceId);
        return;
      }
      await db.licenseOrder.updateMany({ where: { id: order.id, status: 'PENDING_PAYMENT' }, data: { status: 'PAID', paidAt: new Date() } });
      await this.provision(p.organizationId, order.id);
    } catch (e) {
      // Never fail the payment that already committed: record it for a staff retry.
      this.logger.error(`provisioning for invoice ${p.invoiceId} failed: ${(e as Error).message}`);
      await this.jobLog(p.organizationId, 'FAILED', { invoiceId: p.invoiceId }, undefined, (e as Error).message, started);
    }
  }

  /** Idempotent. `force` lets staff provision an order whose invoice is not (fully) paid, e.g. a comped licence. */
  async provision(orgId: string, orderId: string, opts: { force?: boolean } = {}): Promise<ProvisionOutcome> {
    const started = Date.now();
    const db = this.prisma.tenant(orgId);
    const outcome = await db.$transaction(
      async (tx): Promise<{ result: ProvisionOutcome; effects?: Effects }> => {
        await (tx as unknown as Prisma.TransactionClient).$queryRaw`SELECT "id" FROM "LicenseOrder" WHERE "id" = ${orderId} AND "organizationId" = ${orgId} FOR UPDATE`;
        const order = await tx.licenseOrder.findUnique({
          where: { id: orderId },
          include: { items: { include: { addon: { select: { key: true } } } }, plan: true, contact: { select: { id: true, name: true, email: true, preferredLocale: true } }, invoice: { select: { status: true } } },
        });
        if (!order) throw notFound('Order');
        if (order.provisionedAt) return { result: { status: 'already_provisioned', orderId } };
        if (order.status === 'CANCELLED' || order.status === 'REFUNDED') return { result: { status: 'skipped', orderId } };
        if (!opts.force && order.invoice?.status !== 'PAID') throw conflict('ORDER_NOT_PAID', 'The order invoice has not been paid; use force to provision anyway');

        const now = new Date();
        const effects: Effects = { contact: { id: order.contact.id, name: order.contact.name, email: order.contact.email, locale: order.contact.preferredLocale }, orderNumber: order.number };
        const result: ProvisionOutcome = { status: 'provisioned', orderId };
        let nextStatus: 'ACTIVE' | 'PROVISIONING' = 'ACTIVE';

        if (order.kind === 'RENEWAL' && order.licenseId) {
          const lic = await tx.license.findUniqueOrThrow({ where: { id: order.licenseId }, include: { plan: { select: { key: true } } } });
          const extend = (d: Date) => addMonthsClamped(new Date(Math.max(now.getTime(), d.getTime())), 12);
          const updated = await tx.license.update({ where: { id: lic.id }, data: { updatesUntil: extend(lic.updatesUntil), supportUntil: extend(lic.supportUntil), status: lic.status === 'EXPIRED' ? 'ACTIVE' : lic.status } });
          result.licenseId = lic.id;
          effects.license = { id: lic.id, key: lic.key, planKey: lic.plan.key, updatesUntil: updated.updatesUntil, supportUntil: updated.supportUntil, maxInstallations: lic.maxInstallations, renewal: true };
        } else if (order.kind === 'NEW' && order.model === 'PERPETUAL_LICENSE') {
          const existing = await tx.license.findFirst({ where: { originOrderId: order.id } });
          const extra = order.items.filter((i) => i.addon?.key === 'extra-installation').reduce((n, i) => n + D(i.quantity).toNumber(), 0);
          const issuedAt = now;
          const maxInstallations = (order.plan.maxInstallations ?? 1) + extra;
          const license =
            existing ??
            (await (async () => {
              const key = this.crypto.licenseKey();
              const updatesUntil = addMonthsClamped(issuedAt, order.plan.includedUpdateMonths);
              return tx.license.create({
                data: {
                  organizationId: orgId, key, signature: this.licenses.sign({ key, contactId: order.contactId, issuedAt, maxInstallations }, order.plan.key), planId: order.planId, originOrderId: order.id,
                  contactId: order.contactId, status: 'ACTIVE', issuedAt, updatesUntil, supportUntil: updatesUntil, maxInstallations, maxUsers: order.plan.maxUsers, whiteLabel: order.plan.whiteLabel,
                },
              });
            })());
          result.licenseId = license.id;
          if (!existing) effects.license = { id: license.id, key: license.key, planKey: order.plan.key, updatesUntil: license.updatesUntil, supportUntil: license.supportUntil, maxInstallations, renewal: false };
        } else if (order.kind === 'NEW' && order.model === 'MANAGED_HYBRID') {
          const sub = await this.provisionHosting(tx, orgId, order);
          result.subscriptionId = sub.id;
          result.projectId = sub.projectId;
          effects.subscription = { id: sub.id, number: sub.number, projectCode: sub.projectCode };
          nextStatus = 'PROVISIONING'; // implementation work follows; flipped to ACTIVE when the instance goes ONLINE
        }

        await tx.licenseOrder.update({ where: { id: order.id }, data: { status: nextStatus, paidAt: order.paidAt ?? now, provisionedAt: now } });
        return { result, effects };
      },
      { timeout: 30_000, maxWait: 15_000 },
    );

    if (outcome.effects) {
      await this.afterCommit(orgId, outcome.effects);
      await this.jobLog(orgId, 'COMPLETED', { orderId }, outcome.result, undefined, started);
    }
    return outcome.result;
  }

  private async provisionHosting(
    tx: Parameters<Parameters<ReturnType<PrismaService['tenant']>['$transaction']>[0]>[0],
    orgId: string,
    order: { id: string; number: string; contactId: string; planId: string; billingInterval: 'MONTHLY' | 'ANNUAL' | null; currencyCode: string; customerNotes: string | null; plan: { name: string; supportLevel: string | null }; contact: { name: string }; items: { kind: string; description: string; quantity: Prisma.Decimal; unitAmount: Prisma.Decimal; total: Prisma.Decimal }[] },
  ) {
    const existing = await tx.hostingSubscription.findFirst({ where: { orderId: order.id }, select: { id: true, number: true, order: { select: { projectId: true } } } });
    if (existing) return { id: existing.id, number: existing.number, projectId: existing.order?.projectId ?? undefined, projectCode: '' };

    const interval = order.billingInterval ?? 'MONTHLY';
    const meta = parseMeta(order.customerNotes);
    const hostingItems = order.items.filter((i) => i.kind === 'HOSTING');
    let amount = sum(hostingItems.map((i) => i.total));
    let lines = hostingItems.map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unitAmount }));
    if (!hostingItems.length) {
      const price = await tx.pricingPrice.findFirst({ where: { planId: order.planId, kind: interval === 'MONTHLY' ? 'HOSTING_MONTHLY' : 'HOSTING_ANNUAL', isActive: true } });
      amount = price ? D(price.amount) : ZERO;
      lines = [{ description: `${order.plan.name} - managed hosting (${interval.toLowerCase()})`, quantity: D(1), unitPrice: amount }];
    }

    const startDate = toDate(todayStr());
    const frequency = interval === 'MONTHLY' ? 'MONTHLY' : 'YEARLY';
    const firstRun = nextRun(startDate, frequency, 1); // the order invoice already billed the first hosting period in advance; the recurring invoice starts one period later
    const subNumber = await this.numbering.next(tx as never, orgId, 'HOSTING');

    const recurring = await tx.recurringInvoice.create({
      data: {
        organizationId: orgId, name: `Managed hosting - ${order.contact.name} (${subNumber})`, contactId: order.contactId, frequency, intervalCount: 1, startDate, nextRunDate: firstRun,
        daysUntilDue: 14, autoSend: true, currencyCode: order.currencyCode, notes: `Managed hosting ${subNumber} (order ${order.number})`,
        lines: { create: lines.map((l, i) => ({ position: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: 0 })) },
      },
    });
    const subscription = await tx.hostingSubscription.create({
      data: {
        organizationId: orgId, number: subNumber, contactId: order.contactId, planId: order.planId, orderId: order.id, status: 'PROVISIONING', billingInterval: interval, amount,
        currencyCode: order.currencyCode, currentPeriodStart: startDate, currentPeriodEnd: firstRun, slaTier: order.plan.supportLevel ?? 'standard', customDomain: meta.domain, recurringInvoiceId: recurring.id,
      },
    });

    const projectCode = await this.numbering.next(tx as never, orgId, 'IMPL');
    const setupTotal = sum(order.items.filter((i) => i.kind === 'SETUP_FEE').map((i) => i.total));
    const project = await tx.project.create({
      data: {
        organizationId: orgId, code: projectCode, name: `Implementation: ${order.contact.name}`, description: `Onboarding and implementation for ${order.number} (${order.plan.name}).`, contactId: order.contactId,
        status: 'PLANNING', billingType: 'FIXED_PRICE', fixedPrice: setupTotal, currencyCode: order.currencyCode, startDate,
      },
    });
    await tx.licenseOrder.update({ where: { id: order.id }, data: { projectId: project.id } });
    return { id: subscription.id, number: subNumber, projectId: project.id, projectCode };
  }

  private async afterCommit(orgId: string, fx: Effects) {
    const locale = fx.contact.locale ?? 'en';
    const hubUrl = `${this.env.APP_URL}/client-hub`;
    try {
      if (fx.license && !fx.license.renewal) {
        await this.webhooks.emit(orgId, 'license.issued', { licenseId: fx.license.id, plan: fx.license.planKey, contactId: fx.contact.id, orderNumber: fx.orderNumber, updatesUntil: fx.license.updatesUntil.toISOString(), maxInstallations: fx.license.maxInstallations }, `license.issued:${fx.license.id}`);
        if (fx.contact.email) {
          await this.mail.enqueue({
            organizationId: orgId, to: fx.contact.email, templateKey: 'license.issued', locale, entityType: 'License', entityId: fx.license.id,
            vars: { contact: { name: fx.contact.name }, license: { key: fx.license.key, updatesUntil: fx.license.updatesUntil.toISOString().slice(0, 10), supportUntil: fx.license.supportUntil.toISOString().slice(0, 10), maxInstallations: fx.license.maxInstallations }, hub: { url: hubUrl } },
          });
        }
      } else if (fx.license?.renewal && fx.contact.email) {
        await this.mail.enqueue({
          organizationId: orgId, to: fx.contact.email, locale, entityType: 'License', entityId: fx.license.id, subject: 'Your 670Biz updates and support were renewed',
          text: `Hello ${fx.contact.name},\n\nThank you. Updates and support for ${fx.license.key} now run until ${fx.license.updatesUntil.toISOString().slice(0, 10)}.\n\nManage your license: ${hubUrl}`,
        });
      }
      if (fx.subscription && fx.contact.email) {
        await this.mail.enqueue({
          organizationId: orgId, to: fx.contact.email, locale, entityType: 'HostingSubscription', entityId: fx.subscription.id, subject: `Your managed hosting ${fx.subscription.number} is being set up`,
          text: `Hello ${fx.contact.name},\n\nWe received your payment for order ${fx.orderNumber}. Your implementation project ${fx.subscription.projectCode} has been created and our team will contact you to start onboarding.\n\nFollow progress in the client hub: ${hubUrl}`,
        });
      }
    } catch (e) {
      this.logger.warn(`post-provisioning notifications failed: ${(e as Error).message}`);
    }
  }

  /** A paid recurring hosting invoice moves the billing period forward and clears PAST_DUE. */
  private async onRecurringInvoicePaid(orgId: string, invoiceId: string) {
    const db = this.prisma.tenant(orgId);
    const inv = await db.invoice.findUnique({ where: { id: invoiceId }, select: { recurringInvoiceId: true, issueDate: true } });
    if (!inv?.recurringInvoiceId) return;
    const sub = await db.hostingSubscription.findFirst({ where: { recurringInvoiceId: inv.recurringInvoiceId } });
    if (!sub) return;
    const periodStart = inv.issueDate;
    const periodEnd = nextRun(periodStart, sub.billingInterval === 'MONTHLY' ? 'MONTHLY' : 'YEARLY', 1);
    const reactivate = sub.status === 'PAST_DUE';
    await db.hostingSubscription.update({ where: { id: sub.id }, data: { currentPeriodStart: periodStart, currentPeriodEnd: periodEnd, ...(reactivate ? { status: 'ACTIVE' } : {}) } });
    if (reactivate) await this.webhooks.emit(orgId, 'hosting.status_changed', { subscriptionId: sub.id, from: 'PAST_DUE', to: 'ACTIVE' }, `hosting.status_changed:${sub.id}:PAST_DUE>ACTIVE:${invoiceId}`);
  }

  private async jobLog(orgId: string, status: 'COMPLETED' | 'FAILED', payload: object, result: object | undefined, error: string | undefined, started: number) {
    try {
      await this.prisma.jobLog.create({
        data: { organizationId: orgId, queue: 'provisioning', jobName: 'order.provision', status, attempts: 1, payload: payload as never, result: result as never, error: error?.slice(0, 1000), startedAt: new Date(started), finishedAt: new Date(), durationMs: Date.now() - started },
      });
    } catch (e) {
      this.logger.warn(`job log write failed: ${(e as Error).message}`);
    }
  }
}
