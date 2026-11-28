/**
 * Public-site API calls (no login): quote requests and checkout.
 * Totals are NEVER sent: the server recomputes every price from the plan catalogue,
 * so a tampered client cannot change what it is charged.
 */
import type { BillingInterval } from '@670biz/shared';
import { api } from './http';

export interface QuoteRequestPayload {
  planKey: string;
  interval: BillingInterval;
  userCount: number;
  /** AppModule keys, e.g. ACCOUNTING. */
  modules: string[];
  addons: Record<string, number>;
  companyName: string;
  contactName: string;
  email: string;
  phone?: string;
  /** ISO 3166-1 alpha-2. */
  country?: string;
  industry?: string;
  message?: string;
  locale: string;
}

/** POST /api/public/quote-requests */
export function submitQuoteRequest(p: QuoteRequestPayload): Promise<{ reference: string }> {
  return api('/public/quote-requests', {
    method: 'POST',
    auth: false,
    body: {
      planKey: p.planKey,
      interval: p.interval,
      userCount: p.userCount,
      selectedModules: p.modules,
      addons: p.addons,
      companyName: p.companyName,
      contactName: p.contactName,
      email: p.email,
      phone: p.phone || undefined,
      country: p.country || undefined,
      industry: p.industry || undefined,
      message: p.message || undefined,
      locale: p.locale,
      needsDataMigration: (p.addons['data-migration'] ?? 0) > 0,
      needsGatewayIntegration: (p.addons['gateway-integration'] ?? 0) > 0,
      needsTraining: (p.addons['staff-training'] ?? 0) > 0,
    },
  });
}

export type CheckoutMethod = 'card' | 'paypal' | 'bank' | 'qr' | 'wallet';
const METHOD_ENUM: Record<CheckoutMethod, string> = { card: 'STRIPE', paypal: 'PAYPAL', bank: 'BANK_TRANSFER', qr: 'LOCAL_QR', wallet: 'E_WALLET' };

export interface CreateOrderPayload {
  planKey: string;
  interval?: BillingInterval;
  companyName: string;
  contactName: string;
  email: string;
  phone?: string;
  country: string;
  taxId?: string;
  domain?: string;
  paymentMethod: CheckoutMethod;
  locale: string;
  /** Stable per checkout attempt: retries (double click, network blip) return the same order. */
  idempotencyKey: string;
}

export interface CreatedOrder {
  orderNumber: string;
  invoiceNumber: string;
  /** Pay-link token: send the buyer to /pay/<payToken>. */
  payToken: string;
}

/** POST /api/public/orders -> LicenseOrder + issued Invoice + pay link */
export function createOrder(p: CreateOrderPayload): Promise<CreatedOrder> {
  return api('/public/orders', {
    method: 'POST',
    auth: false,
    headers: { 'Idempotency-Key': p.idempotencyKey },
    body: {
      planKey: p.planKey,
      interval: p.interval,
      companyName: p.companyName,
      contactName: p.contactName,
      email: p.email,
      phone: p.phone || undefined,
      country: p.country,
      taxId: p.taxId || undefined,
      domain: p.domain || undefined,
      paymentMethod: METHOD_ENUM[p.paymentMethod],
      locale: p.locale,
    },
  });
}
