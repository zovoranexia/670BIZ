/** Event types a webhook endpoint may subscribe to. `*` = every event. */
export const WEBHOOK_EVENTS = [
  'invoice.issued',
  'invoice.paid',
  'invoice.voided',
  'payment.recorded',
  'quote.accepted',
  'contact.created',
  'lead.converted',
  'ticket.created',
  'ticket.resolved',
  'license.issued',
  'license.revoked',
  'hosting.status_changed',
  '*',
] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export const isWebhookEvent = (v: string): v is WebhookEventName => (WEBHOOK_EVENTS as readonly string[]).includes(v);
