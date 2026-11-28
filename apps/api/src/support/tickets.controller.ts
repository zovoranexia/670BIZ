import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { hubRatingBody, hubReplyBody, idParams, ticketAssign, ticketCreate, ticketListQuery, ticketMessageBody, ticketPatch } from './support.schemas.js';
import { TicketsService } from './tickets.service.js';

/** Back-office helpdesk. Internal notes are part of these responses; they never appear in the Client Hub controller below. */
@ApiTags('Support')
@Controller('support')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get('lookups')
  @RequirePermission('ticket:read')
  lookups(@Ctx() ctx: AuthContext) {
    return this.tickets.lookups(ctx);
  }

  @Get('tickets/stats')
  @RequirePermission('ticket:read')
  stats(@Ctx() ctx: AuthContext) {
    return this.tickets.stats(ctx);
  }

  @Get('tickets')
  @RequirePermission('ticket:read')
  @Validate({ query: ticketListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof ticketListQuery>) {
    return this.tickets.list(ctx, q);
  }

  @Get('tickets/:id')
  @RequirePermission('ticket:read')
  @Validate({ params: idParams })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.tickets.get(ctx, id);
  }

  @Post('tickets')
  @RequirePermission('ticket:create')
  @Validate({ body: ticketCreate })
  @Audit('ticket.create', 'Ticket')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof ticketCreate>) {
    return this.tickets.create(ctx, b);
  }

  @Patch('tickets/:id')
  @RequirePermission('ticket:update')
  @Validate({ params: idParams, body: ticketPatch })
  @Audit('ticket.update', 'Ticket')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof ticketPatch>) {
    return this.tickets.update(ctx, id, b);
  }

  @Post('tickets/:id/assign')
  @HttpCode(200)
  @RequirePermission('ticket:assign')
  @Validate({ params: idParams, body: ticketAssign })
  @Audit('ticket.assign', 'Ticket')
  assign(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof ticketAssign>) {
    return this.tickets.assign(ctx, id, b.assigneeId);
  }

  @Post('tickets/:id/messages')
  @RequirePermission('ticket:reply')
  @Validate({ params: idParams, body: ticketMessageBody })
  @Audit('ticket.reply', 'Ticket')
  reply(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof ticketMessageBody>) {
    return this.tickets.addMessage(ctx, id, b);
  }

  @Delete('tickets/:id')
  @HttpCode(204)
  @RequirePermission('ticket:delete')
  @Validate({ params: idParams })
  @Audit('ticket.delete', 'Ticket')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.tickets.remove(ctx, id);
  }
}

/**
 * Customer side of the ticket thread. Mounted on the same prefix as the licensing Client Hub
 * (which already owns GET/POST /client-hub/tickets); every query is limited to the caller's own
 * contacts, only PUBLIC messages are returned, and agent identities are reduced to a display name.
 */
@ApiTags('Client hub')
@Controller('client-hub/tickets')
export class HubTicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get(':id')
  @RequirePermission('client_hub:read_tickets')
  @Validate({ params: idParams })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.tickets.hubGet(ctx, id);
  }

  @Post(':id/messages')
  @RequirePermission('client_hub:create_tickets')
  @Validate({ params: idParams, body: hubReplyBody })
  @Audit('ticket.customer_reply', 'Ticket')
  reply(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof hubReplyBody>) {
    return this.tickets.hubReply(ctx, id, b);
  }

  @Post(':id/rating')
  @HttpCode(200)
  @RequirePermission('client_hub:create_tickets')
  @Validate({ params: idParams, body: hubRatingBody })
  @Audit('ticket.rate', 'Ticket')
  rate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof hubRatingBody>) {
    return this.tickets.hubRate(ctx, id, b.rating);
  }
}
