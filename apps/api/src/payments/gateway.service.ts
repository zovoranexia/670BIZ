import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, type GatewayProvider } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { CryptoService } from '../common/crypto.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { ENV, type Env } from '../config/env.js';
import { InvoicePaymentsService } from '../invoicing/invoice-payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ManualGatewayAdapter } from './adapters/manual.adapter.js';
import { PayPalAdapter } from './adapters/paypal.adapter.js';
import { StripeAdapter, ZERO_DECIMAL } from './adapters/stripe.adapter.js';
import { WebhookSignatureError, type GatewayConfigRuntime, type PaymentGatewayAdapter } from './gateway.types.js';

const PAYABLE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'];

/**
 * Pluggable payment gateways. Adding a gateway = implement `PaymentGatewayAdapter`
 * and register it below; nothing else (pay link, settlement, ledger) changes.
 */
@Injectable()
export class GatewayService {
  private readonly logger = new Logger('Gateways');
  private readonly adapters = new Map<GatewayProvider, PaymentGatewayAdapter>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly payments: InvoicePaymentsService,
  ) {
    for (const p of ['BANK_TRANSFER', 'LOCAL_QR', 'E_WALLET', 'CASH'] as const) this.adapters.set(p, new ManualGatewayAdapter(p));
    this.adapters.set('STRIPE', new StripeAdapter());
    this.adapters.set('PAYPAL', new PayPalAdapter());
  }

  /** Test seam / extension point. */
  register(adapter: PaymentGatewayAdapter) {
    this.adapters.set(adapter.provider, adapter);
  }

  private adapter(provider: GatewayProvider): PaymentGatewayAdapter {
    const a = this.adapters.get(provider);
    if (!a) throw badRequest('GATEWAY_UNSUPPORTED', `No adapter for ${provider}`);
    return a;
  }

  toRuntime(row: { id: string; organizationId: string; provider: GatewayProvider; displayName: string; mode: 'TEST' | 'LIVE'; credentialsCiphertext: string | null; settings: unknown }): GatewayConfigRuntime {
    return { id: row.id, organizationId: row.organizationId, provider: row.provider, displayName: row.displayName, mode: row.mode, credentials: row.credentialsCiphertext ? (JSON.parse(this.crypto.decrypt(row.credentialsCiphertext)) as Record<string, string>) : {}, settings: (row.settings as Record<string, unknown>) ?? {} };
  }

  // ------------------------------------------------------------------ staff: gateway configuration

  async listConfigs(ctx: AuthContext) {
    const rows = await this.prisma.tenant(ctx.orgId).paymentGatewayConfig.findMany({ orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }] });
    // Secrets are write-only: never returned, only whether they are set.
    return rows.map(({ credentialsCiphertext, ...r }) => ({ ...r, hasCredentials: !!credentialsCiphertext }));
  }

  async saveConfig(ctx: AuthContext, id: string | null, dto: { provider?: GatewayProvider; displayName?: string; mode?: 'TEST' | 'LIVE'; isActive?: boolean; isDefault?: boolean; credentials?: Record<string, string>; settings?: Record<string, unknown>; bankAccountId?: string | null; supportedCurrencies?: string[] }) {
    const db = this.prisma.tenant(ctx.orgId);
    const data: Record<string, unknown> = {};
    for (const k of ['displayName', 'mode', 'isActive', 'isDefault', 'settings', 'bankAccountId', 'supportedCurrencies'] as const) if (dto[k] !== undefined) data[k] = dto[k];
    if (dto.credentials) {
      data.credentialsCiphertext = this.crypto.encrypt(JSON.stringify(dto.credentials));
      data.keyVersion = this.crypto.keyVersion;
    }
    if (dto.bankAccountId && !(await db.bankAccount.findUnique({ where: { id: dto.bankAccountId } }))) throw badRequest('BANK_ACCOUNT_NOT_FOUND', 'Bank account not found');
    if (!id) {
      if (!dto.provider || !dto.displayName) throw badRequest('INVALID_GATEWAY', 'provider and displayName are required');
      const row = await db.paymentGatewayConfig.create({ data: { provider: dto.provider, displayName: dto.displayName, ...data } as never });
      return { ...row, credentialsCiphertext: undefined, hasCredentials: !!row.credentialsCiphertext };
    }
    if (!(await db.paymentGatewayConfig.findUnique({ where: { id } }))) throw notFound('Gateway');
    const row = await db.paymentGatewayConfig.update({ where: { id }, data });
    return { ...row, credentialsCiphertext: undefined, hasCredentials: !!row.credentialsCiphertext };
  }

  // ------------------------------------------------------------------ public: pay-link initiation

  /** Active gateways an invoice can be paid with (no secrets). */
  async methodsFor(orgId: string, currency: string) {
    const rows = await this.prisma.paymentGatewayConfig.findMany({ where: { organizationId: orgId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }] });
    return rows.filter((r) => !r.supportedCurrencies.length || r.supportedCurrencies.includes(currency)).map((r) => ({ id: r.id, provider: r.provider, displayName: r.displayName, manual: this.adapters.get(r.provider)?.manual ?? true, mode: r.mode }));
  }

  /**
   * Start a payment for the invoice behind a pay link. Idempotent per
   * (pay link, gateway, amount): re-clicking returns the same pending transaction
   * (and the same provider session) instead of creating another charge.
   */
  async initiate(input: { payLinkId: string; organizationId: string; invoiceId: string; configId: string; returnUrl: string; cancelUrl: string }) {
    const db = this.prisma.tenant(input.organizationId);
    const inv = await db.invoice.findUnique({ where: { id: input.invoiceId }, include: { contact: { select: { email: true } } } });
    if (!inv || !PAYABLE.includes(inv.status) || !D(inv.balanceDue).isPositive()) throw conflict('INVOICE_NOT_PAYABLE', 'This invoice cannot be paid');
    const configRow = await db.paymentGatewayConfig.findFirst({ where: { id: input.configId, isActive: true } });
    if (!configRow) throw badRequest('GATEWAY_NOT_AVAILABLE', 'That payment method is not available');
    if (configRow.supportedCurrencies.length && !configRow.supportedCurrencies.includes(inv.currencyCode)) throw badRequest('GATEWAY_NOT_AVAILABLE', 'That payment method is not available');
    const config = this.toRuntime(configRow);
    const adapter = this.adapter(config.provider);
    const amount = D(inv.balanceDue);
    const baseKey = `paylink:${input.payLinkId}:${config.id}:${amount.toFixed(4)}`;

    // One OPEN transaction per (pay link, gateway, amount): re-clicking returns it. A transaction that already
    // settled (or failed) is never reused: the invoice may have been refunded and be payable again for the same
    // amount, and a reused settled transaction would swallow the new payment (settlement is idempotent per transaction).
    const open = await db.gatewayTransaction.findFirst({ where: { idempotencyKey: { startsWith: baseKey }, status: { in: ['INITIATED', 'PENDING'] } }, orderBy: { createdAt: 'desc' } });
    if (open?.response) return { transactionId: open.id, ...(open.response as Record<string, unknown>), reused: true };
    let tx = open;
    let idempotencyKey = open?.idempotencyKey ?? baseKey;
    try {
      if (!tx) {
        const earlier = await db.gatewayTransaction.count({ where: { idempotencyKey: { startsWith: baseKey } } });
        idempotencyKey = earlier ? `${baseKey}:${randomUUID()}` : baseKey;
        tx = await db.gatewayTransaction.create({ data: { gatewayConfigId: config.id, provider: config.provider, type: 'CHARGE', status: 'INITIATED', amount, currencyCode: inv.currencyCode, idempotencyKey, request: { invoiceId: inv.id, payLinkId: input.payLinkId } } as never });
      }
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') tx = await db.gatewayTransaction.findFirst({ where: { idempotencyKey } });
      else throw e;
    }
    if (!tx) throw conflict('TRANSACTION_CONFLICT', 'Please retry');

    try {
      const charge = await adapter.createCharge({ config, transactionId: tx.id, invoice: { id: inv.id, number: inv.number, amount, currency: inv.currencyCode, customerEmail: inv.contact.email }, returnUrl: input.returnUrl, cancelUrl: input.cancelUrl, idempotencyKey });
      const response = { status: charge.status, redirectUrl: charge.redirectUrl, instructions: charge.instructions };
      await db.gatewayTransaction.update({ where: { id: tx.id }, data: { status: 'PENDING', externalId: charge.externalId, response: response as never } });
      await this.prisma.invoiceAccessLog.create({ data: { organizationId: input.organizationId, invoiceId: inv.id, payLinkId: input.payLinkId, action: 'PAYMENT_STARTED' } });
      return { transactionId: tx.id, ...response };
    } catch (e) {
      await db.gatewayTransaction.update({ where: { id: tx.id }, data: { status: 'FAILED', failureReason: (e as Error).message.slice(0, 300) } });
      await this.prisma.invoiceAccessLog.create({ data: { organizationId: input.organizationId, invoiceId: inv.id, payLinkId: input.payLinkId, action: 'PAYMENT_FAILED' } });
      this.logger.warn(`charge failed (${config.provider}): ${(e as Error).message}`);
      throw badRequest('GATEWAY_ERROR', 'The payment provider could not start this payment. Please try again or choose another method.');
    }
  }

  // ------------------------------------------------------------------ settlement (idempotent)

  /**
   * Record a successful payment for a gateway transaction. Safe to call any number
   * of times (webhook retries, double clicks, a staff confirmation racing a
   * webhook): the payment is created under key `gw:<transactionId>`, so it is
   * applied exactly once, and only then is the transaction marked SUCCEEDED.
   */
  async settle(organizationId: string, transactionId: string, opts: { bankAccountId?: string; userId?: string; reference?: string; fromProvider?: boolean } = {}) {
    const db = this.prisma.tenant(organizationId);
    const tx = await db.gatewayTransaction.findUnique({ where: { id: transactionId } });
    if (!tx) throw notFound('Gateway transaction');
    const invoiceId = (tx.request as { invoiceId?: string } | null)?.invoiceId;
    if (!invoiceId) throw badRequest('NO_INVOICE', 'Transaction is not linked to an invoice');
    if (tx.status === 'SUCCEEDED' && tx.paymentId) return { paymentId: tx.paymentId, created: false };
    // A signature-verified provider "succeeded" outranks an earlier failure: Stripe Checkout reports every declined card
    // as payment_failed and lets the payer retry in the same session, so FAILED may still end in a real charge.
    if (tx.status === 'CANCELLED' || (tx.status === 'FAILED' && !opts.fromProvider)) throw conflict('TRANSACTION_CLOSED', `Transaction is ${tx.status.toLowerCase()}`);

    const config = await db.paymentGatewayConfig.findUniqueOrThrow({ where: { id: tx.gatewayConfigId } });
    const method = ({ STRIPE: 'STRIPE', PAYPAL: 'PAYPAL', BANK_TRANSFER: 'BANK_TRANSFER', LOCAL_QR: 'LOCAL_QR', E_WALLET: 'E_WALLET', CASH: 'CASH' } as const)[config.provider];
    const payLinkId = (tx.request as { payLinkId?: string } | null)?.payLinkId;
    const result = await this.payments.apply({
      organizationId, invoiceId, amount: tx.amount, method, gatewayConfigId: config.id, bankAccountId: opts.bankAccountId, payLinkId, reference: opts.reference ?? tx.externalId ?? undefined, idempotencyKey: `gw:${tx.id}`, createdById: opts.userId,
    });
    await db.gatewayTransaction.updateMany({ where: { id: tx.id, status: { in: opts.fromProvider ? ['INITIATED', 'PENDING', 'FAILED'] : ['INITIATED', 'PENDING'] } }, data: { status: 'SUCCEEDED', paymentId: result.paymentId, failureReason: null } });
    await this.prisma.invoiceAccessLog.create({ data: { organizationId, invoiceId, payLinkId, action: 'PAYMENT_SUCCEEDED' } });
    return { paymentId: result.paymentId, created: result.created };
  }

  async pendingManual(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).gatewayTransaction.findMany({ where: { status: 'PENDING', provider: { in: ['BANK_TRANSFER', 'LOCAL_QR', 'E_WALLET', 'CASH'] } }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async confirmManual(ctx: AuthContext, transactionId: string, dto: { bankAccountId?: string; reference?: string }) {
    const tx = await this.prisma.tenant(ctx.orgId).gatewayTransaction.findUnique({ where: { id: transactionId } });
    if (!tx) throw notFound('Gateway transaction');
    if (!this.adapter(tx.provider).manual) throw forbidden('NOT_MANUAL', 'Only manual gateways can be confirmed by staff');
    return this.settle(ctx.orgId, transactionId, { bankAccountId: dto.bankAccountId, userId: ctx.userId, reference: dto.reference });
  }

  // ------------------------------------------------------------------ inbound webhooks

  /**
   * Public webhook endpoint logic. Order of operations:
   * 1. verify the signature over the raw bytes (reject forgeries);
   * 2. insert into the inbox (UNIQUE provider+externalEventId): a duplicate delivery is acknowledged and skipped;
   * 3. process; on failure the event is marked FAILED and the provider retries (reprocessing is idempotent).
   */
  async handleWebhook(provider: GatewayProvider, configId: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<{ status: 'processed' | 'duplicate' | 'ignored' }> {
    const row = await this.prisma.paymentGatewayConfig.findFirst({ where: { id: configId, provider } });
    if (!row) throw notFound('Gateway');
    const adapter = this.adapter(provider);
    if (!adapter.parseWebhook) throw badRequest('WEBHOOK_UNSUPPORTED', 'This gateway does not use webhooks');
    const config = this.toRuntime(row);

    let event;
    try {
      event = await adapter.parseWebhook(rawBody, headers, config);
    } catch (e) {
      if (e instanceof WebhookSignatureError) {
        await this.prisma.gatewayWebhookEvent.create({ data: { organizationId: row.organizationId, provider, externalEventId: `invalid:${this.crypto.sha256(rawBody.toString('utf8') + Date.now())}`, eventType: 'invalid_signature', payload: {}, signatureValid: false, status: 'IGNORED', error: e.message } }).catch(() => undefined);
        throw badRequest('INVALID_SIGNATURE', 'Webhook signature verification failed');
      }
      throw e;
    }

    let inbox;
    try {
      inbox = await this.prisma.gatewayWebhookEvent.create({ data: { organizationId: row.organizationId, provider, externalEventId: event.externalEventId, eventType: event.type, payload: event.raw as never, signatureValid: true, status: 'RECEIVED' } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const prior = await this.prisma.gatewayWebhookEvent.findUniqueOrThrow({ where: { provider_externalEventId: { provider, externalEventId: event.externalEventId } } });
        if (prior.status === 'PROCESSED' || prior.status === 'IGNORED') return { status: 'duplicate' };
        inbox = prior; // earlier attempt failed: process again
      } else throw e;
    }

    try {
      const outcome = await this.process(adapter, config, event);
      await this.prisma.gatewayWebhookEvent.update({ where: { id: inbox.id }, data: { status: outcome === 'ignored' ? 'IGNORED' : 'PROCESSED', processedAt: new Date(), attempts: { increment: 1 }, error: null } });
      return { status: outcome };
    } catch (e) {
      await this.prisma.gatewayWebhookEvent.update({ where: { id: inbox.id }, data: { status: 'FAILED', attempts: { increment: 1 }, error: (e as Error).message.slice(0, 400) } });
      throw e;
    }
  }

  private async process(adapter: PaymentGatewayAdapter, config: GatewayConfigRuntime, event: Awaited<ReturnType<NonNullable<PaymentGatewayAdapter['parseWebhook']>>>): Promise<'processed' | 'ignored'> {
    if (event.outcome === 'IGNORED') return 'ignored';
    const db = this.prisma.tenant(config.organizationId);
    const tx = await db.gatewayTransaction.findFirst({ where: { gatewayConfigId: config.id, OR: [...(event.externalId ? [{ externalId: event.externalId }] : []), ...(event.transactionId ? [{ id: event.transactionId }] : [])] } });
    if (!tx) return 'ignored'; // an event for something we did not initiate

    if (event.outcome === 'REQUIRES_CAPTURE') {
      await adapter.capture?.(config, event.externalId!);
      return 'processed';
    }
    if (event.outcome === 'FAILED') {
      await db.gatewayTransaction.updateMany({ where: { id: tx.id, status: { in: ['INITIATED', 'PENDING'] } }, data: { status: 'FAILED', failureReason: event.failureReason?.slice(0, 300) } });
      return 'processed';
    }
    // SUCCEEDED: the amount the provider says it collected must equal what we asked for.
    if (event.currency && event.currency.toUpperCase() !== tx.currencyCode.toUpperCase()) throw conflict('CURRENCY_MISMATCH', `Provider currency ${event.currency} does not match expected ${tx.currencyCode}`);
    // Providers charge whole minor units (cents) while invoice totals carry 4 decimals: allow half a minor unit of rounding.
    const tolerance = ZERO_DECIMAL.has(tx.currencyCode.toUpperCase()) ? D('0.5') : D('0.005');
    if (event.amount && D(event.amount).minus(tx.amount).abs().greaterThan(tolerance)) throw conflict('AMOUNT_MISMATCH', `Provider amount ${event.amount} does not match expected ${tx.amount.toFixed(2)}`);
    await this.settle(config.organizationId, tx.id, { fromProvider: true });
    return 'processed';
  }
}
