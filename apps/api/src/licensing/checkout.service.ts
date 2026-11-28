import { Inject, Injectable, Logger } from '@nestjs/common';
import type { BillingInterval, OrderItemKind, OrderKind, PlanModel, Prisma } from '@prisma/client';
import { USER_BLOCK_SIZE, estimate, getAddon, getPlan, type Estimate } from '@670biz/shared';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D, sum, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { ENV, type Env } from '../config/env.js';
import { InvoicesService } from '../invoicing/invoices.service.js';
import { systemContext } from '../invoicing/recurring.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { centsToDec, encodeMeta, normalizeDomain, type OrderMeta } from './licensing.util.js';
import type { checkoutBody, quoteRequestBody } from './licensing.schemas.js';
import { CatalogService } from './catalog.service.js';
import { PlatformService } from './platform.service.js';

interface ItemSpec {
  kind: OrderItemKind;
  priceId?: string;
  addonId?: string;
  description: string;
  quantity: number;
  unitAmount: Dec;
  /** Items billed on the order invoice. Recurring HOSTING items are billed by the hosting RecurringInvoice instead. */
  invoiced: boolean;
}

interface Priced {
  plan: Prisma.PricingPlanGetPayload<{ include: { prices: true } }>;
  addonRows: Map<string, { id: string; name: string }>;
  est: Estimate;
}

export interface OrderResult {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  payToken: string;
}

const PAYABLE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'];

/**
 * Public quote requests, checkout and renewals. Prices are ALWAYS recomputed here with the shared
 * `estimate()` over the live catalog (the Platform > Pricing admin); nothing the browser sends about
 * money is trusted. Orders store the price they were sold at, so later price edits never change them.
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger('Checkout');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly platform: PlatformService,
    private readonly catalog: CatalogService,
    private readonly numbering: NumberingService,
    private readonly invoices: InvoicesService,
    private readonly mail: MailService,
    private readonly crypto: CryptoService,
  ) {}

  // ------------------------------------------------------------------ pricing

  /** Validates plan + add-on keys against the live catalog and prices with the shared estimator. */
  private async price(orgId: string, input: { planKey: string; interval?: BillingInterval; userCount?: number; addons?: Record<string, number> }): Promise<Priced> {
    const { catalog, planRows, addonRows: addonDbRows, incompletePlans } = await this.catalog.loadCatalog(orgId);
    const plan = planRows.find((p) => p.key === input.planKey);
    if (!plan) throw badRequest('UNKNOWN_PLAN', 'Unknown or unavailable plan');
    const def = getPlan(input.planKey, catalog);
    // Active but not fully priced in the admin yet: refuse instead of charging a wrong amount.
    if (!def || def.model !== plan.model) throw badRequest('PLAN_NOT_PRICED', incompletePlans.includes(plan.key) ? 'This plan is not fully priced yet and cannot be ordered' : 'Unknown or unavailable plan');

    const requested = Object.entries(input.addons ?? {}).filter(([, q]) => q > 0);
    const addonRows = new Map<string, { id: string; name: string }>();
    for (const [key] of requested) {
      const row = addonDbRows.find((r) => r.key === key);
      const addonDef = getAddon(key, catalog);
      if (!row || !addonDef) throw badRequest('UNKNOWN_ADDON', `Unknown add-on: ${key}`);
      if ((row.appliesTo && row.appliesTo !== plan.model) || (addonDef.appliesTo && addonDef.appliesTo !== plan.model)) {
        throw badRequest('ADDON_NOT_APPLICABLE', `Add-on "${key}" does not apply to this plan`);
      }
      addonRows.set(key, { id: row.id, name: row.name });
    }
    const est = estimate({ planKey: plan.key, interval: input.interval ?? 'MONTHLY', userCount: input.userCount ?? 0, addons: Object.fromEntries(requested) }, catalog);
    return { plan, addonRows, est };
  }

  private itemsFor(p: Priced): ItemSpec[] {
    const priceOf = (kind: string) => p.plan.prices.find((x) => x.kind === kind)?.id;
    const interval = p.est.interval;
    return p.est.lines.map((l): ItemSpec => {
      const unitAmount = centsToDec(l.unitCents);
      switch (l.kind) {
        case 'license':
          return { kind: 'LICENSE', priceId: priceOf('LICENSE_ONE_TIME'), description: `${p.plan.name} - perpetual license`, quantity: l.quantity, unitAmount, invoiced: true };
        case 'setup':
          return { kind: 'SETUP_FEE', priceId: priceOf('SETUP_FEE'), description: `${p.plan.name} - setup and implementation`, quantity: l.quantity, unitAmount, invoiced: true };
        case 'hosting':
          return { kind: 'HOSTING', priceId: priceOf(interval === 'MONTHLY' ? 'HOSTING_MONTHLY' : 'HOSTING_ANNUAL'), description: `${p.plan.name} - managed hosting (${interval.toLowerCase()})`, quantity: l.quantity, unitAmount, invoiced: false };
        case 'users':
          return { kind: 'HOSTING', description: `Additional users, blocks of ${USER_BLOCK_SIZE} (${interval.toLowerCase()})`, quantity: l.quantity, unitAmount, invoiced: false };
        case 'addon': {
          const row = p.addonRows.get(l.ref)!;
          return { kind: 'ADDON', addonId: row.id, description: row.name, quantity: l.quantity, unitAmount, invoiced: true };
        }
        default:
          return { kind: 'SUPPORT_RENEWAL', description: l.ref, quantity: l.quantity, unitAmount, invoiced: true };
      }
    });
  }

  // ------------------------------------------------------------------ quote requests

  async createQuoteRequest(b: z.infer<typeof quoteRequestBody>): Promise<{ reference: string }> {
    const orgId = await this.platform.orgId();
    const db = this.prisma.tenant(orgId);
    const priced = b.planKey ? await this.price(orgId, { planKey: b.planKey, interval: b.interval, userCount: b.userCount, addons: b.addons }) : null;
    const addonKeys = priced ? [...priced.addonRows.keys()] : [];
    const est = priced?.est;
    const breakdown = est
      ? { currency: 'USD', computedBy: 'server', ...est, oneTime: money(est.oneTimeCents), recurring: money(est.recurringCents), firstYear: money(est.firstYearCents) }
      : null;

    const row = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, orgId, 'QUOTE_REQUEST');
      return tx.b2BQuoteRequest.create({
        data: {
          number, planId: priced?.plan.id, companyName: b.companyName, contactName: b.contactName, email: b.email, phone: b.phone, country: b.country, industry: b.industry,
          employeeCount: b.employeeCount, userCount: b.userCount, selectedModules: b.selectedModules ?? [], addonKeys,
          needsDataMigration: !!b.needsDataMigration || addonKeys.includes('data-migration'),
          needsGatewayIntegration: !!b.needsGatewayIntegration || addonKeys.includes('gateway-integration'),
          needsTraining: !!b.needsTraining || addonKeys.includes('staff-training'),
          desiredBillingInterval: b.interval ?? 'MONTHLY', preferredLocale: b.locale ?? 'en', message: b.message,
          currencyCode: 'USD', estimatedSetupFee: est ? centsToDec(est.oneTimeCents) : D(0), estimatedHostingFee: est ? centsToDec(est.recurringCents) : D(0),
          estimateBreakdown: breakdown as never, utm: b.utm as never, status: 'NEW',
        } as never,
      });
    });

    try {
      await this.mail.enqueue({
        organizationId: orgId, to: b.email, locale: b.locale, entityType: 'B2BQuoteRequest', entityId: row.id,
        subject: `We received your quote request ${row.number}`,
        text: `Hello ${b.contactName},\n\nThank you for your interest. We received your quote request for ${b.companyName}. Your reference is ${row.number}. Our team will contact you shortly.\n\n670Biz`,
      });
    } catch (e) {
      this.logger.warn(`quote confirmation mail failed: ${(e as Error).message}`);
    }
    return { reference: row.number };
  }

  // ------------------------------------------------------------------ checkout

  /**
   * Creates (or, for a repeated Idempotency-Key, returns) the order + issued invoice.
   * The key is serialized with a Postgres advisory lock and remembered in the activity log,
   * so a retry or a double-click can never produce two orders.
   */
  async checkout(b: z.infer<typeof checkoutBody>, idempotencyKey?: string): Promise<Omit<OrderResult, 'orderId'>> {
    const orgId = await this.platform.orgId();
    const strip = ({ orderId: _o, ...rest }: OrderResult) => rest;
    if (!idempotencyKey) return strip(await this.checkoutOnce(orgId, b));

    const hash = this.crypto.sha256(`checkout:${idempotencyKey}`);
    // Everything that decides what is bought (and for whom): a retry must repeat it exactly, otherwise the key is being reused.
    const fingerprint = this.crypto.sha256(JSON.stringify([b.email, b.planKey, b.interval ?? null, b.userCount ?? 0, Object.entries(b.addons ?? {}).filter(([, q]) => q > 0).sort(([x], [y]) => (x < y ? -1 : 1)), b.domain ?? null]));
    const result = await this.prisma.$transaction(
      async (lock) => {
        await lock.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hash}))`;
        const prior = await lock.activityLog.findFirst({ where: { organizationId: orgId, action: 'checkout.idempotency', entityType: 'IdempotencyKey', entityId: hash } });
        if (prior) {
          const changes = prior.changes as { orderId?: string; email?: string; fingerprint?: string } | null;
          if (changes?.email !== b.email || (changes?.fingerprint !== undefined && changes.fingerprint !== fingerprint)) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
          const order = await lock.licenseOrder.findFirst({ where: { id: changes?.orderId ?? '', organizationId: orgId }, include: { invoice: { select: { number: true, payLinks: { where: { revokedAt: null }, take: 1, orderBy: { createdAt: 'desc' }, select: { token: true } } } } } });
          const token = order?.invoice?.payLinks[0]?.token;
          if (order && order.invoice && token) return { orderId: order.id, orderNumber: order.number, invoiceNumber: order.invoice.number, payToken: token };
        }
        const created = await this.checkoutOnce(orgId, b);
        await lock.activityLog.create({ data: { organizationId: orgId, action: 'checkout.idempotency', entityType: 'IdempotencyKey', entityId: hash, changes: { orderId: created.orderId, email: b.email, fingerprint } } });
        return created;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
    return strip(result);
  }

  private async checkoutOnce(orgId: string, b: z.infer<typeof checkoutBody>): Promise<OrderResult> {
    const domain = b.domain ? normalizeDomain(b.domain) : undefined;
    if (b.domain && !domain) throw badRequest('INVALID_DOMAIN', 'Enter a valid domain name, e.g. erp.company.com');
    const priced = await this.price(orgId, { planKey: b.planKey, interval: b.interval, userCount: b.userCount, addons: b.addons });
    const contact = await this.findOrCreateContact(orgId, b);
    const meta: OrderMeta = { company: b.companyName, contactName: b.contactName, phone: b.phone, country: b.country, taxId: b.taxId, domain: domain ?? undefined, paymentMethod: b.paymentMethod, locale: b.locale, userCount: b.userCount, notes: b.notes };
    return this.createOrder(orgId, {
      contactId: contact.id, plan: priced.plan, kind: 'NEW', interval: priced.plan.model === 'MANAGED_HYBRID' ? priced.est.interval : null, items: this.itemsFor(priced), meta,
    });
  }

  /** Same email -> same customer Contact (advisory-locked so concurrent retries cannot duplicate it). Never overwrites an existing contact. */
  private findOrCreateContact(orgId: string, b: z.infer<typeof checkoutBody>) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`contact:${orgId}:${b.email}`}))`;
      const existing = await tx.contact.findFirst({ where: { organizationId: orgId, email: { equals: b.email, mode: 'insensitive' }, deletedAt: null }, orderBy: { createdAt: 'asc' } });
      if (existing) return existing;
      return tx.contact.create({
        data: { organizationId: orgId, type: 'COMPANY', isCustomer: true, name: b.companyName, firstName: b.contactName, email: b.email, phone: b.phone, taxId: b.taxId, preferredLocale: b.locale, source: 'checkout', customFields: { country: b.country } },
      });
    });
  }

  /** Order + items + ISSUED invoice (via InvoicesService under the platform system context). */
  private async createOrder(orgId: string, spec: { contactId: string; plan: { id: string; model: PlanModel; name: string }; kind: OrderKind; interval: BillingInterval | null; items: ItemSpec[]; meta: OrderMeta; licenseId?: string }): Promise<OrderResult> {
    const db = this.prisma.tenant(orgId);
    const invoiced = spec.items.filter((i) => i.invoiced);
    const total = sum(invoiced.map((i) => D(i.unitAmount).times(i.quantity)));
    if (!total.isPositive()) throw badRequest('NOTHING_TO_PAY', 'The order total must be greater than zero');

    const order = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, orgId, 'LICENSE_ORDER');
      return tx.licenseOrder.create({
        data: {
          number, kind: spec.kind, model: spec.plan.model, status: 'PENDING_PAYMENT', contactId: spec.contactId, planId: spec.plan.id, billingInterval: spec.interval ?? undefined, licenseId: spec.licenseId,
          currencyCode: 'USD', subtotal: total, total, customerNotes: encodeMeta(spec.meta),
          items: { create: spec.items.map((i) => ({ kind: i.kind, priceId: i.priceId, addonId: i.addonId, description: i.description, quantity: i.quantity, unitAmount: i.unitAmount, total: D(i.unitAmount).times(i.quantity) })) },
        } as never,
      });
    });

    try {
      const ctx = systemContext(orgId);
      const invoice = await this.invoices.create(
        ctx,
        {
          contactId: spec.contactId, currencyCode: 'USD', reference: order.number, shippingAmount: '0', issue: true,
          notes: `Order ${order.number}`,
          lines: invoiced.map((i) => ({ description: i.quantity > 1 ? `${i.description} x ${i.quantity}` : i.description, quantity: String(i.quantity), unitPrice: D(i.unitAmount).toFixed(4), discountPercent: '0' })),
        },
        { source: 'LICENSE_ORDER' },
      );
      const token = invoice.payLink?.token;
      if (!token) throw new Error('Invoice was issued without a pay link');
      await db.licenseOrder.update({ where: { id: order.id }, data: { invoiceId: invoice.id } });
      return { orderId: order.id, orderNumber: order.number, invoiceNumber: invoice.number, payToken: token };
    } catch (e) {
      await db.licenseOrder.updateMany({ where: { id: order.id, status: 'PENDING_PAYMENT' }, data: { status: 'FAILED' } });
      throw e;
    }
  }

  // ------------------------------------------------------------------ renewal (client hub)

  /** Annual updates + support renewal for the caller's own perpetual license. Returns the open order if one is already awaiting payment. */
  async renewLicense(ctx: AuthContext, licenseId: string): Promise<Omit<OrderResult, 'orderId'>> {
    if (!ctx.contactIds) throw forbidden('CLIENT_ONLY', 'Only customer accounts can renew licenses');
    const db = this.prisma.tenant(ctx.orgId);
    const license = await db.license.findFirst({ where: { id: licenseId, contactId: { in: [...ctx.contactIds] } }, include: { plan: { include: { prices: { where: { isActive: true } } } } } });
    if (!license) throw notFound('License');
    if (license.status === 'REVOKED') throw conflict('LICENSE_REVOKED', 'A revoked license cannot be renewed');
    if (license.plan.model !== 'PERPETUAL_LICENSE') throw conflict('NOT_RENEWABLE', 'Only perpetual licenses have an updates and support renewal');

    const open = await db.licenseOrder.findFirst({ where: { licenseId, kind: 'RENEWAL', status: 'PENDING_PAYMENT' }, orderBy: { createdAt: 'desc' }, include: { invoice: { select: { number: true, status: true, payLinks: { where: { revokedAt: null }, take: 1, select: { token: true } } } } } });
    const openToken = open?.invoice?.payLinks[0]?.token;
    if (open?.invoice && openToken && PAYABLE.includes(open.invoice.status)) return { orderNumber: open.number, invoiceNumber: open.invoice.number, payToken: openToken };

    // The renewal price is the one currently set in the pricing admin (invoices are in USD).
    const dbPrice = license.plan.prices.find((p) => p.kind === 'SUPPORT_RENEWAL_ANNUAL' && p.currencyCode === 'USD' && D(p.amount).isPositive());
    const unitAmount = dbPrice ? D(dbPrice.amount) : null;
    if (!unitAmount) throw conflict('NOT_RENEWABLE', 'No renewal price is configured for this plan');
    const created = await this.createOrder(ctx.orgId, {
      contactId: license.contactId, plan: license.plan, kind: 'RENEWAL', interval: null, licenseId: license.id,
      items: [{ kind: 'SUPPORT_RENEWAL', priceId: dbPrice?.id, description: `${license.plan.name} - updates and support renewal (12 months) for ${license.key}`, quantity: 1, unitAmount, invoiced: true }],
      meta: { notes: `Renewal of ${license.key}` },
    });
    return { orderNumber: created.orderNumber, invoiceNumber: created.invoiceNumber, payToken: created.payToken };
  }
}

const money = (cents: number) => centsToDec(cents).toFixed(2);
