import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { can, ContactsService } from './contacts.service.js';

export interface InteractionInput {
  contactId?: string;
  leadId?: string;
  type: string;
  subject?: string;
  body?: string;
  occurredAt?: Date;
  durationMinutes?: number;
  outcome?: string;
  followUpAt?: Date;
}

@Injectable()
export class InteractionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contacts: ContactsService,
  ) {}

  /** Both the contact (supplier/contact rule) and the lead must exist in the caller's organization. */
  private async assertTarget(ctx: AuthContext, t: { contactId?: string; leadId?: string }, action: 'read') {
    if (t.contactId) await this.contacts.assertAccessible(ctx, t.contactId, action);
    if (t.leadId) {
      // A lead's timeline is pipeline data: interaction:* alone must not open it (e.g. support agents have no lead permissions).
      if (!can(ctx, 'lead:read')) throw forbidden('MISSING_PERMISSION', 'Missing permission: lead:read');
      if (!(await this.prisma.tenant(ctx.orgId).lead.findUnique({ where: { id: t.leadId }, select: { id: true } }))) throw notFound('Lead');
    }
  }

  async list(ctx: AuthContext, q: PageQuery & { contactId?: string; leadId?: string; type?: string }) {
    if (!q.contactId && !q.leadId) throw badRequest('TARGET_REQUIRED', 'Pass contactId or leadId');
    await this.assertTarget(ctx, q, 'read');
    const where: Prisma.InteractionWhereInput = { ...(q.contactId ? { contactId: q.contactId } : {}), ...(q.leadId ? { leadId: q.leadId } : {}), ...(q.type ? { type: q.type as never } : {}) };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([db.interaction.findMany({ where, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], ...skipTake(q) }), db.interaction.count({ where })]);
    return paged(items, total, q);
  }

  async create(ctx: AuthContext, b: InteractionInput) {
    await this.assertTarget(ctx, b, 'read');
    return this.prisma.tenant(ctx.orgId).interaction.create({ data: { ...b, createdById: ctx.userId } as never });
  }
}
