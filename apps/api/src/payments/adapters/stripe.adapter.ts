import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ChargeRequest, ChargeResult, GatewayConfigRuntime, ParsedWebhook, PaymentGatewayAdapter } from '../gateway.types.js';
import { WebhookSignatureError } from '../gateway.types.js';

const API = 'https://api.stripe.com/v1';
const TOLERANCE_SECONDS = 300;

/** Currencies Stripe treats as zero-decimal (amount is NOT multiplied by 100). */
export const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);

/** Stripe Checkout (hosted page). Credentials: { secretKey, webhookSecret }. */
export class StripeAdapter implements PaymentGatewayAdapter {
  readonly provider = 'STRIPE' as const;
  readonly manual = false;

  async createCharge(req: ChargeRequest): Promise<ChargeResult> {
    const secret = req.config.credentials.secretKey;
    if (!secret) throw new Error('Stripe secret key is not configured');
    const cur = req.invoice.currency.toUpperCase();
    const minor = ZERO_DECIMAL.has(cur) ? req.invoice.amount.toFixed(0) : req.invoice.amount.times(100).toFixed(0);
    const body = new URLSearchParams({
      mode: 'payment',
      success_url: req.returnUrl,
      cancel_url: req.cancelUrl,
      client_reference_id: req.transactionId,
      'metadata[gatewayTransactionId]': req.transactionId,
      'payment_intent_data[metadata][gatewayTransactionId]': req.transactionId,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': cur.toLowerCase(),
      'line_items[0][price_data][unit_amount]': minor,
      'line_items[0][price_data][product_data][name]': `Invoice ${req.invoice.number}`,
    });
    if (req.invoice.customerEmail) body.set('customer_email', req.invoice.customerEmail);
    const res = await fetch(`${API}/checkout/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': req.idempotencyKey },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (!res.ok || !json.id || !json.url) throw new Error(`Stripe error: ${json.error?.message ?? res.status}`);
    return { status: 'REQUIRES_ACTION', externalId: json.id, redirectUrl: json.url };
  }

  /** Stripe-Signature: t=<unix>,v1=<hmac_sha256(secret, `${t}.${rawBody}`)>. */
  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, config: GatewayConfigRuntime): Promise<ParsedWebhook> {
    const secret = config.credentials.webhookSecret;
    const header = headers['stripe-signature'];
    if (!secret || typeof header !== 'string') throw new WebhookSignatureError('Missing signature or secret');
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
    const t = Number(parts.t);
    if (!t || Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) throw new WebhookSignatureError('Timestamp outside tolerance');
    const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
    const provided = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
    const ok = provided.some((sig) => sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
    if (!ok) throw new WebhookSignatureError('Signature mismatch');

    const event = JSON.parse(rawBody.toString('utf8')) as { id: string; type: string; data: { object: { id?: string; payment_status?: string; amount_total?: number; currency?: string; metadata?: Record<string, string>; last_payment_error?: { message?: string } } } };
    const o = event.data.object;
    const base = { externalEventId: event.id, type: event.type, externalId: o.id, transactionId: o.metadata?.gatewayTransactionId, raw: event };
    if (event.type === 'checkout.session.completed' && o.payment_status === 'paid') {
      const cur = (o.currency ?? '').toUpperCase();
      const amount = o.amount_total === undefined ? undefined : ZERO_DECIMAL.has(cur) ? String(o.amount_total) : (o.amount_total / 100).toFixed(2);
      return { ...base, outcome: 'SUCCEEDED', amount, currency: cur };
    }
    if (event.type === 'checkout.session.expired' || event.type === 'payment_intent.payment_failed') return { ...base, outcome: 'FAILED', failureReason: o.last_payment_error?.message ?? event.type };
    return { ...base, outcome: 'IGNORED' };
  }
}
