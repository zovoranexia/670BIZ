import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D, r4, ZERO } from '../common/money.js';
import { paged, skipTake, toDate, type PageQuery } from '../common/pagination.js';
import { DomainEvents } from '../events/domain-events.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { LeadCreate, LeadUpdate } from './crm.schemas.js';
import { can } from './contacts.service.js';
import { CustomFieldsService } from './custom-fields.service.js';

@Injectable()
export class LeadsService {
  private readonly logger = new Logger('Leads');

  constructor(
    private readonly prisma: PrismaService,
    private readonly customFields: CustomFieldsService,
    private readonly events: DomainEvents,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  // ------------------------------------------------------------------ stages
  stages(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).leadStage.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { leads: true } } } });
  }

  async createStage(ctx: AuthContext, b: { name: string; sortOrder?: number; probability: number; type: 'OPEN' | 'WON' | 'LOST'; color?: string | null }) {
    const db = this.prisma.tenant(ctx.orgId);
    const sortOrder = b.sortOrder ?? ((await db.leadStage.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1;
    return db.leadStage.create({ data: { ...b, sortOrder, probability: b.type === 'WON' ? 100 : b.type === 'LOST' ? 0 : b.probability } as never });
  }

  async updateStage(ctx: AuthContext, id: string, b: { name?: string; sortOrder?: number; probability?: number; type?: 'OPEN' | 'WON' | 'LOST'; color?: string | null }) {
    const db = this.prisma.tenant(ctx.orgId);
    const stage = await db.leadStage.findUnique({ where: { id } });
    if (!stage) throw notFound('Lead stage');
    const type = b.type ?? stage.type;
    if (b.type && b.type !== stage.type && (await db.lead.count({ where: { stageId: id } }))) throw conflict('STAGE_IN_USE', 'Move the leads out of this stage before changing its type');
    const data = { ...b, ...(type === 'WON' ? { probability: 100 } : type === 'LOST' ? { probability: 0 } : {}) };
    return db.leadStage.update({ where: { id }, data: data as never });
  }

  async removeStage(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.leadStage.findUnique({ where: { id } }))) throw notFound('Lead stage');
    if (await db.lead.count({ where: { stageId: id } })) throw conflict('STAGE_IN_USE', 'Move the leads out of this stage first');
    await db.leadStage.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ leads
  private async activeOwner(ctx: AuthContext, ownerId?: string | null) {
    if (ownerId && !(await this.prisma.tenant(ctx.orgId).membership.findFirst({ where: { userId: ownerId, status: 'ACTIVE' }, select: { id: true } }))) {
      throw badRequest('INVALID_OWNER', 'Owner must be an active member of this organization');
    }
  }

  async list(ctx: AuthContext, q: PageQuery & { stageId?: string; ownerId?: string; status?: string }) {
    const and: Prisma.LeadWhereInput[] = [];
    if (q.stageId) and.push({ stageId: q.stageId });
    if (q.ownerId) and.push({ ownerId: q.ownerId });
    if (q.status) and.push({ status: q.status as never });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { company: contains }, { email: contains }, { phone: contains }] });
    }
    const where = { AND: and };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.lead.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { stage: { select: { id: true, name: true, type: true, probability: true } }, owner: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.lead.count({ where }),
    ]);
    return paged(items, total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const lead = await db.lead.findUnique({
      where: { id },
      include: { stage: true, owner: { select: { id: true, name: true, email: true } }, convertedContact: { select: { id: true, name: true, email: true } } },
    });
    if (!lead) throw notFound('Lead');
    const interactions = can(ctx, 'interaction:read') ? await db.interaction.findMany({ where: { leadId: id }, orderBy: { occurredAt: 'desc' }, take: 20 }) : null;
    return { ...lead, interactions };
  }

  async create(ctx: AuthContext, b: LeadCreate) {
    const db = this.prisma.tenant(ctx.orgId);
    const stage = b.stageId
      ? await db.leadStage.findUnique({ where: { id: b.stageId } })
      : await db.leadStage.findFirst({ where: { type: 'OPEN' }, orderBy: { sortOrder: 'asc' } });
    if (!stage) throw badRequest('NO_STAGE', b.stageId ? 'Lead stage not found' : 'Create a pipeline stage first');
    if (stage.type !== 'OPEN') throw badRequest('INVALID_STAGE', 'New leads must start in an open stage');
    await this.activeOwner(ctx, b.ownerId);
    const customFields = await this.customFields.validate(ctx.orgId, 'LEAD', b.customFields);
    const { customFields: _cf, expectedCloseDate, stageId: _s, ...rest } = b;
    return db.lead.create({
      data: { ...rest, stageId: stage.id, expectedCloseDate: expectedCloseDate ? toDate(expectedCloseDate) : undefined, customFields: customFields as Prisma.InputJsonValue, createdById: ctx.userId } as never,
      include: { stage: { select: { id: true, name: true, type: true } } },
    });
  }

  async update(ctx: AuthContext, id: string, b: LeadUpdate) {
    const db = this.prisma.tenant(ctx.orgId);
    const current = await db.lead.findUnique({ where: { id }, select: { id: true, customFields: true } });
    if (!current) throw notFound('Lead');
    await this.activeOwner(ctx, b.ownerId);
    const { customFields, expectedCloseDate, ...rest } = b;
    const data: Record<string, unknown> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (customFields !== undefined) data.customFields = (await this.customFields.validate(ctx.orgId, 'LEAD', customFields, current.customFields)) as Prisma.InputJsonValue;
    if (expectedCloseDate !== undefined) data.expectedCloseDate = expectedCloseDate ? toDate(expectedCloseDate) : null;
    return db.lead.update({ where: { id }, data: data as never, include: { stage: { select: { id: true, name: true, type: true } } } });
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const lead = await db.lead.findUnique({ where: { id }, select: { id: true, convertedContactId: true } });
    if (!lead) throw notFound('Lead');
    if (lead.convertedContactId) throw conflict('LEAD_CONVERTED', 'A converted lead is kept for history and cannot be deleted');
    await db.$transaction(async (tx) => {
      await tx.interaction.updateMany({ where: { leadId: id, contactId: { not: null } }, data: { leadId: null } });
      await tx.interaction.deleteMany({ where: { leadId: id } });
      await tx.lead.delete({ where: { id } });
    });
  }

  /** Moving into a WON stage marks the lead won (CONVERTED), into LOST marks it lost; an OPEN stage (re)opens it. */
  async move(ctx: AuthContext, id: string, stageId: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const [lead, stage] = await Promise.all([db.lead.findUnique({ where: { id } }), db.leadStage.findUnique({ where: { id: stageId } })]);
    if (!lead) throw notFound('Lead');
    if (!stage) throw badRequest('INVALID_STAGE', 'Lead stage not found');
    if (lead.convertedContactId) throw conflict('LEAD_CONVERTED', 'A lead converted to a contact cannot change stage');
    const status = stage.type === 'WON' ? 'CONVERTED' : stage.type === 'LOST' ? 'LOST' : 'OPEN';
    const data: Prisma.LeadUncheckedUpdateInput = { stageId, status };
    if (status === 'CONVERTED') data.convertedAt = lead.convertedAt ?? new Date();
    else data.convertedAt = null;
    if (status === 'LOST') data.lostReason = lead.lostReason ?? 'Moved to a lost stage';
    else data.lostReason = null;
    return db.lead.update({ where: { id }, data, include: { stage: { select: { id: true, name: true, type: true } } } });
  }

  async markLost(ctx: AuthContext, id: string, reason: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const lead = await db.lead.findUnique({ where: { id } });
    if (!lead) throw notFound('Lead');
    if (lead.status === 'CONVERTED') throw conflict('LEAD_CONVERTED', 'A converted lead cannot be marked lost');
    const lostStage = await db.leadStage.findFirst({ where: { type: 'LOST' }, orderBy: { sortOrder: 'asc' } });
    return db.lead.update({
      where: { id },
      data: { status: 'LOST', lostReason: reason, convertedAt: null, ...(lostStage ? { stageId: lostStage.id } : {}) },
      include: { stage: { select: { id: true, name: true, type: true } } },
    });
  }

  /**
   * Converts a lead into a contact (or links an existing one, by id or by e-mail) in ONE transaction:
   * contact + lead status/convertedAt/convertedContactId + an Interaction note. `lead.converted` is
   * emitted only after the commit.
   */
  async convert(ctx: AuthContext, id: string, b: { contactId?: string; type?: 'PERSON' | 'COMPANY'; note?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    const lead = await db.lead.findUnique({ where: { id } });
    if (!lead) throw notFound('Lead');
    if (lead.convertedContactId) throw conflict('ALREADY_CONVERTED', 'This lead has already been converted');
    if (lead.status === 'LOST') throw conflict('LEAD_LOST', 'A lost lead cannot be converted; move it back to an open stage first');

    let existing = null as Awaited<ReturnType<typeof db.contact.findFirst>>;
    if (b.contactId) {
      existing = await db.contact.findFirst({ where: { id: b.contactId, deletedAt: null } });
      if (!existing) throw badRequest('INVALID_CONTACT', 'Contact not found');
    } else if (lead.email) {
      existing = await db.contact.findFirst({ where: { email: { equals: lead.email, mode: 'insensitive' }, deletedAt: null }, orderBy: { createdAt: 'asc' } });
    }
    if (existing && existing.isSupplier && !existing.isCustomer && !can(ctx, 'supplier:read')) throw forbidden('MISSING_PERMISSION', 'Missing permission: supplier:read');
    if (!existing && !can(ctx, 'contact:create')) throw forbidden('MISSING_PERMISSION', 'Missing permission: contact:create');
    const wonStage = await db.leadStage.findFirst({ where: { type: 'WON' }, orderBy: { sortOrder: 'asc' } });

    const result = await db.$transaction(async (tx) => {
      const type = b.type ?? (lead.company ? 'COMPANY' : 'PERSON');
      const contact =
        existing ??
        (await tx.contact.create({
          data: {
            type,
            isCustomer: true,
            name: type === 'COMPANY' ? (lead.company ?? lead.name) : lead.name,
            email: lead.email,
            phone: lead.phone,
            source: lead.source ?? 'lead',
            ownerId: lead.ownerId,
            tags: lead.tags,
            createdById: ctx.userId,
          } as never,
        }));
      // Claim the lead in the WHERE: of two simultaneous conversions only one matches; the other rolls back its new contact.
      const claimed = await tx.lead.updateMany({
        where: { id, convertedContactId: null, status: { not: 'LOST' } },
        data: { status: 'CONVERTED', convertedAt: new Date(), convertedContactId: contact.id, lostReason: null, ...(wonStage ? { stageId: wonStage.id } : {}) },
      });
      if (claimed.count !== 1) throw conflict('ALREADY_CONVERTED', 'This lead has already been converted or was changed meanwhile');
      const converted = await tx.lead.findUniqueOrThrow({ where: { id }, include: { stage: { select: { id: true, name: true, type: true } } } });
      await tx.interaction.create({
        data: {
          contactId: contact.id,
          leadId: id,
          type: 'NOTE',
          subject: 'Lead converted',
          body: [`Lead "${lead.name}"${lead.company ? ` (${lead.company})` : ''} was converted${existing ? ' and linked to this existing contact' : ' into this contact'}.`, b.note].filter(Boolean).join('\n'),
          createdById: ctx.userId,
        } as never,
      });
      return { lead: converted, contact, linkedExisting: Boolean(existing) };
    });

    await this.events.emit('lead.converted', { organizationId: ctx.orgId, leadId: id, contactId: result.contact.id });
    const hooks: Promise<unknown>[] = [this.webhooks.emit(ctx.orgId, 'lead.converted', { leadId: id, contactId: result.contact.id }, `lead.converted:${id}`)];
    if (!result.linkedExisting) hooks.push(this.webhooks.emit(ctx.orgId, 'contact.created', { contactId: result.contact.id, name: result.contact.name, email: result.contact.email }, `contact.created:${result.contact.id}`));
    for (const h of hooks) h.catch((e: Error) => this.logger.warn(`webhook emit failed: ${e.message}`));
    return result;
  }

  // ------------------------------------------------------------------ pipeline
  /** Per stage: lead count, sum of expectedValue and weighted value (value x stage probability; lost leads weigh 0). */
  async pipeline(ctx: AuthContext, ownerId?: string, search?: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const [stages, groups] = await Promise.all([
      db.leadStage.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      db.lead.groupBy({ by: ['stageId', 'status'], where: this.boardWhere(ownerId, search), _count: { _all: true }, _sum: { expectedValue: true } }),
    ]);
    let totalCount = 0;
    let totalValue = ZERO;
    let totalWeighted = ZERO;
    const out = stages.map((s) => {
      let count = 0;
      let value = ZERO;
      let weighted = ZERO;
      for (const g of groups.filter((x) => x.stageId === s.id)) {
        const v = D(g._sum.expectedValue ?? 0);
        count += g._count._all;
        value = value.plus(v);
        if (g.status !== 'LOST') weighted = weighted.plus(r4(v.times(s.probability).dividedBy(100)));
      }
      totalCount += count;
      totalValue = totalValue.plus(value);
      totalWeighted = totalWeighted.plus(weighted);
      return { stageId: s.id, name: s.name, type: s.type, probability: s.probability, sortOrder: s.sortOrder, count, totalValue: value.toFixed(4), weightedValue: weighted.toFixed(4) };
    });
    return { stages: out, totals: { count: totalCount, totalValue: totalValue.toFixed(4), weightedValue: totalWeighted.toFixed(4) } };
  }

  private boardWhere(ownerId?: string, search?: string): Prisma.LeadWhereInput {
    const and: Prisma.LeadWhereInput[] = [];
    if (ownerId) and.push({ ownerId });
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      and.push({ OR: [{ name: contains }, { company: contains }, { email: contains }, { phone: contains }] });
    }
    return { AND: and };
  }

  /** Kanban data in one call: every stage with its totals (count, value, weighted value) and its first `perStage` leads (highest score first). */
  async board(ctx: AuthContext, q: { ownerId?: string; q?: string; perStage: number }) {
    const db = this.prisma.tenant(ctx.orgId);
    const summary = await this.pipeline(ctx, q.ownerId, q.q);
    const base = this.boardWhere(q.ownerId, q.q);
    const columns = await Promise.all(
      summary.stages.map(async (s) => {
        const leads = await db.lead.findMany({
          where: { AND: [base, { stageId: s.stageId }] },
          orderBy: [{ score: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          take: q.perStage,
          include: { owner: { select: { id: true, name: true } } },
        });
        return { ...s, leads, hasMore: s.count > leads.length };
      }),
    );
    return { stages: columns, totals: summary.totals };
  }

  /** Re-numbers the stages in the given order. The list must contain every stage of the organization exactly once. */
  async reorderStages(ctx: AuthContext, ids: string[]) {
    const db = this.prisma.tenant(ctx.orgId);
    const existing = await db.leadStage.findMany({ select: { id: true } });
    const set = new Set(ids);
    if (set.size !== ids.length || existing.length !== ids.length || existing.some((e) => !set.has(e.id))) {
      throw badRequest('INVALID_ORDER', 'The new order must list every stage exactly once');
    }
    await db.$transaction(ids.map((id, i) => db.leadStage.update({ where: { id }, data: { sortOrder: i } })));
    return this.stages(ctx);
  }
}
