import { Module } from '@nestjs/common';
import { CannedRepliesService } from './canned-replies.service.js';
import { SupportConfigController } from './config.controller.js';
import { DepartmentsService } from './departments.service.js';
import { KbController, PublicKbController } from './kb.controller.js';
import { KbService } from './kb.service.js';
import { SlaService } from './sla.service.js';
import { HubTicketsController, TicketsController } from './tickets.controller.js';
import { TicketsService } from './tickets.service.js';

/**
 * Helpdesk (tickets, departments, SLA policies, canned replies) and the knowledge base.
 * Also serves the customer side of a ticket thread under /client-hub/tickets/:id and a read-only
 * public help center under /public/kb/:orgSlug.
 */
@Module({
  controllers: [TicketsController, HubTicketsController, SupportConfigController, KbController, PublicKbController],
  providers: [SlaService, TicketsService, DepartmentsService, CannedRepliesService, KbService],
  exports: [TicketsService, SlaService],
})
export class SupportModule {}
