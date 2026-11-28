import type { GatewayMode, GatewayProvider } from '@prisma/client';
import type { Dec } from '../common/money.js';

/** A gateway configuration with its secrets decrypted (never serialized to clients). */
export interface GatewayConfigRuntime {
  id: string;
  organizationId: string;
  provider: GatewayProvider;
  displayName: string;
  mode: GatewayMode;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
}

export interface ChargeRequest {
  config: GatewayConfigRuntime;
  /** Our GatewayTransaction id; echoed back by the provider so webhooks can be matched. */
  transactionId: string;
  invoice: { id: string; number: string; amount: Dec; currency: string; customerEmail?: string | null };
  returnUrl: string;
  cancelUrl: string;
  /** Sent to the provider so a retried request never creates a second charge. */
  idempotencyKey: string;
}

export interface ChargeResult {
  /** REQUIRES_ACTION: send the payer to `redirectUrl`. PENDING_MANUAL: show `instructions`; staff confirm receipt. */
  status: 'REQUIRES_ACTION' | 'PENDING_MANUAL';
  externalId?: string;
  redirectUrl?: string;
  instructions?: Record<string, unknown>;
  raw?: unknown;
}

export interface ParsedWebhook {
  /** Provider event id: the inbox de-duplicates on (provider, externalEventId). */
  externalEventId: string;
  type: string;
  /** Matches GatewayTransaction.externalId (session / order id). */
  externalId?: string;
  transactionId?: string;
  outcome: 'SUCCEEDED' | 'FAILED' | 'REQUIRES_CAPTURE' | 'IGNORED';
  amount?: string;
  currency?: string;
  failureReason?: string;
  raw: unknown;
}

export class WebhookSignatureError extends Error {}

export interface PaymentGatewayAdapter {
  readonly provider: GatewayProvider;
  /** Manual gateways never confirm themselves; staff mark the payment received. */
  readonly manual: boolean;
  createCharge(req: ChargeRequest): Promise<ChargeResult>;
  /** Verifies the signature over the EXACT raw bytes and normalizes the event. Throws WebhookSignatureError. */
  parseWebhook?(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, config: GatewayConfigRuntime): Promise<ParsedWebhook>;
  /** PayPal: capture an approved order. */
  capture?(config: GatewayConfigRuntime, externalId: string): Promise<void>;
}
