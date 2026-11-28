import type { ChargeRequest, ChargeResult, GatewayConfigRuntime, ParsedWebhook, PaymentGatewayAdapter } from '../gateway.types.js';
import { WebhookSignatureError } from '../gateway.types.js';

const base = (c: GatewayConfigRuntime) => (c.mode === 'LIVE' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

/**
 * PayPal Orders v2. Credentials: { clientId, clientSecret, webhookId }.
 * NOTE: written against PayPal's published API but NOT exercised against live or
 * sandbox PayPal in this repository's tests (no network credentials). Verify in
 * the PayPal sandbox before enabling in production.
 */
export class PayPalAdapter implements PaymentGatewayAdapter {
  readonly provider = 'PAYPAL' as const;
  readonly manual = false;

  private async token(config: GatewayConfigRuntime): Promise<string> {
    const { clientId, clientSecret } = config.credentials;
    if (!clientId || !clientSecret) throw new Error('PayPal credentials are not configured');
    const res = await fetch(`${base(config)}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json()) as { access_token?: string };
    if (!res.ok || !json.access_token) throw new Error('PayPal authentication failed');
    return json.access_token;
  }

  async createCharge(req: ChargeRequest): Promise<ChargeResult> {
    const token = await this.token(req.config);
    const res = await fetch(`${base(req.config)}/v2/checkout/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': req.idempotencyKey },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{ reference_id: req.transactionId, custom_id: req.transactionId, description: `Invoice ${req.invoice.number}`, amount: { currency_code: req.invoice.currency, value: req.invoice.amount.toFixed(2) } }],
        payment_source: { paypal: { experience_context: { return_url: req.returnUrl, cancel_url: req.cancelUrl, user_action: 'PAY_NOW' } } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json()) as { id?: string; links?: { rel: string; href: string }[]; message?: string };
    const approve = json.links?.find((l) => l.rel === 'payer-action' || l.rel === 'approve')?.href;
    if (!res.ok || !json.id || !approve) throw new Error(`PayPal error: ${json.message ?? res.status}`);
    return { status: 'REQUIRES_ACTION', externalId: json.id, redirectUrl: approve };
  }

  async capture(config: GatewayConfigRuntime, externalId: string): Promise<void> {
    const token = await this.token(config);
    const res = await fetch(`${base(config)}/v2/checkout/orders/${encodeURIComponent(externalId)}/capture`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': `capture-${externalId}` }, body: '{}', signal: AbortSignal.timeout(15_000) });
    if (!res.ok && res.status !== 422) throw new Error(`PayPal capture failed (${res.status})`); // 422 = already captured
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, config: GatewayConfigRuntime): Promise<ParsedWebhook> {
    const h = (k: string) => (Array.isArray(headers[k]) ? headers[k]![0] : (headers[k] as string | undefined));
    const webhookId = config.credentials.webhookId;
    if (!webhookId) throw new WebhookSignatureError('PayPal webhook id is not configured');
    const event = JSON.parse(rawBody.toString('utf8')) as { id: string; event_type: string; resource: { id?: string; custom_id?: string; amount?: { value?: string; currency_code?: string }; supplementary_data?: { related_ids?: { order_id?: string } }; purchase_units?: { reference_id?: string; custom_id?: string }[] } };
    const token = await this.token(config);
    const res = await fetch(`${base(config)}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'), transmission_sig: h('paypal-transmission-sig'), transmission_time: h('paypal-transmission-time'), webhook_id: webhookId, webhook_event: event }),
      signal: AbortSignal.timeout(15_000),
    });
    const verdict = (await res.json()) as { verification_status?: string };
    if (verdict.verification_status !== 'SUCCESS') throw new WebhookSignatureError('PayPal signature verification failed');

    const r = event.resource;
    const out = { externalEventId: event.id, type: event.event_type, raw: event };
    if (event.event_type === 'CHECKOUT.ORDER.APPROVED') return { ...out, externalId: r.id, transactionId: r.purchase_units?.[0]?.custom_id ?? r.purchase_units?.[0]?.reference_id, outcome: 'REQUIRES_CAPTURE' };
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') return { ...out, externalId: r.supplementary_data?.related_ids?.order_id, transactionId: r.custom_id, outcome: 'SUCCEEDED', amount: r.amount?.value, currency: r.amount?.currency_code };
    if (event.event_type === 'PAYMENT.CAPTURE.DENIED' || event.event_type === 'PAYMENT.CAPTURE.DECLINED') return { ...out, externalId: r.supplementary_data?.related_ids?.order_id, transactionId: r.custom_id, outcome: 'FAILED', failureReason: event.event_type };
    return { ...out, outcome: 'IGNORED' };
  }
}
