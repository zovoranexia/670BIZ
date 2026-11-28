import { Injectable, Logger } from '@nestjs/common';

/**
 * In-process domain events, emitted AFTER the originating transaction commits.
 * Handlers run sequentially; a failing handler is logged and never fails the
 * request that caused the event (the business transaction already committed).
 * Cross-process side effects (emails, webhooks, provisioning) go through BullMQ.
 */
export interface DomainEventMap {
  'invoice.issued': { organizationId: string; invoiceId: string };
  'invoice.paid': { organizationId: string; invoiceId: string; paymentId: string };
  'invoice.voided': { organizationId: string; invoiceId: string };
  'payment.recorded': { organizationId: string; paymentId: string; invoiceId?: string };
  'lead.converted': { organizationId: string; leadId: string; contactId: string };
}
export type DomainEventName = keyof DomainEventMap;
type Handler<K extends DomainEventName> = (payload: DomainEventMap[K]) => Promise<void> | void;

@Injectable()
export class DomainEvents {
  private readonly logger = new Logger('DomainEvents');
  private readonly handlers = new Map<DomainEventName, Handler<never>[]>();

  on<K extends DomainEventName>(event: K, handler: Handler<K>): void {
    const list = this.handlers.get(event) ?? [];
    list.push(handler as Handler<never>);
    this.handlers.set(event, list);
  }

  async emit<K extends DomainEventName>(event: K, payload: DomainEventMap[K]): Promise<void> {
    for (const h of this.handlers.get(event) ?? []) {
      try {
        await (h as Handler<K>)(payload);
      } catch (e) {
        this.logger.error(`handler for ${event} failed: ${(e as Error).message}`);
      }
    }
  }
}
