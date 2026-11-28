import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PermissionKey } from '@670biz/shared';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { can } from '../crm/contacts.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import { SlaService, type SlaTicketRow } from './sla.service.js';
import type { hubReplyBody, TicketCreate, TicketListQuery, TicketPatch, ticketMessageBody } from './support.schemas.js';
import { ACTIVE_STATUSES, isFinal, isPausing, readSlaMeta, transition, writeSlaMeta, type LifecycleState, type SlaTarget, type TicketStatusName } from './ticket-lifecycle.js';

/** SYSTEM messages carry one of these as JSON in `body`; they are internal and never reach the customer. */
export type TicketEvent =
  | { event: 'status'; from: string; to: string; by?: 'customer' }
  | { event: 'priority'; from: string; to: string }
  | { event: 'department'; from: string | null; to: string | null }
  | { event: 'assignee'; from: { id: string; name: string } | null; to: { id: string; name: string } | null };

const SORTS = new Set(['number', 'subject', 'priority', 'status', 'createdAt', 'lastActivityAt', 'resolutionDueAt']);

const LIST_INCLUDE = {
  department: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true, email: true } },
  contact: { select: { id: true, name: true, email: true } },
} as const;

type TicketRow = Prisma.TicketGetPayload<{ include: typeof LIST_INCLUDE }>;

const targetOut = (t: SlaTarget) => ({ dueAt: t.dueAt, state: t.state, remainingMs: t.remainingMs, metOnTime: t.metOnTime, stopped: t.stopped, totalMs: t.totalMs });

@Injectable()
export class TicketsService {
  private readonly logger = new Logger('Tickets');

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly sla: SlaService,
    private readonly mail: MailService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  // ------------------------------------------------------------------ shaping

  private lifecycleOf(t: Pick<SlaTicketRow, 'status' | 'resolvedAt' | 'firstResponseDueAt' | 'resolutionDueAt' | 'customFields'> & { firstRespondedAt: Date | null; closedAt: Date | null }): LifecycleState {
    return {
      status: t.status as TicketStatusName,
      firstRespondedAt: t.firstRespondedAt,
      resolvedAt: t.resolvedAt,
      closedAt: t.closedAt,
      firstResponseDueAt: t.firstResponseDueAt,
      resolutionDueAt: t.resolutionDueAt,
      sla: readSlaMeta(t.customFields),
    };
  }

  /** Row + live SLA evaluation. The internal pause bookkeeping stays out of the payload. */
  private shape<T extends SlaTicketRow & { customFields: unknown }>(t: T, now: Date) {
    const ev = this.sla.evaluate(t, now);
    const meta = readSlaMeta(t.customFields);
    const { customFields, ...rest } = t;
    const cf = customFields && typeof customFields === 'object' ? { ...(customFields as Record<string, unknown>) } : {};
    delete cf._sla;
    return {
      ...rest,
      customFields: Object.keys(cf).length ? cf : null,
      slaBreached: ev.breachedFlag,
      sla: {
        breached: ev.breachedFlag,
        atRisk: ev.atRisk,
        paused: meta.pausedAt !== null && isPausing(t.status),
        nextDueAt: ev.nextDueAt,
        firstResponse: targetOut(ev.firstResponse),
        resolution: targetOut(ev.resolution),
      },
    };
  }

  // ------------------------------------------------------------------ lookups

  /** Members who can work tickets (role grants ticket:reply). */
  async assignableUsers(orgId: string, onlyIds?: string[]) {
    const rows = await this.prisma.tenant(orgId).membership.findMany({
      where: {
        status: 'ACTIVE',
        ...(onlyIds ? { userId: { in: onlyIds } } : {}),
        role: { key: { not: 'CLIENT' }, permissions: { some: { permission: { key: 'ticket:reply' } } } },
        user: { status: 'ACTIVE', deletedAt: null },
      },
      select: { user: { select: { id: true, name: true, email: true } }, role: { select: { key: true, name: true } } },
      orderBy: { user: { name: 'asc' } },
    });
    return rows.map((m) => ({ id: m.user.id, name: m.user.name, email: m.user.email, role: m.role.name }));
  }

  private async assertAssignable(orgId: string, userId: string) {
    if (!(await this.assignableUsers(orgId, [userId])).length) throw badRequest('INVALID_ASSIGNEE', 'The assignee must be an active team member who can work tickets');
  }

  async lookups(ctx: AuthContext) {
    const db = this.prisma.tenant(ctx.orgId);
    const [departments, agents] = await Promise.all([db.supportDepartment.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }), this.assignableUsers(ctx.orgId)]);
    return { departments, agents };
  }

  private async leastBusyMember(orgId: string, departmentId: string): Promise<string | null> {
    const db = this.prisma.tenant(orgId);
    const dept = await db.supportDepartment.findFirst({ where: { id: departmentId }, include: { members: { select: { userId: true } } } });
    if (!dept?.members.length) return null;
    const eligible = await this.assignableUsers(orgId, dept.members.map((m) => m.userId));
    if (!eligible.length) return null;
    const load = await db.ticket.groupBy({ by: ['assigneeId'], where: { assigneeId: { in: eligible.map((e) => e.id) }, status: { in: [...ACTIVE_STATUSES] as never } }, _count: { _all: true } });
    const count = new Map(load.map((l) => [l.assigneeId, l._count._all]));
    return [...eligible].sort((a, b) => (count.get(a.id) ?? 0) - (count.get(b.id) ?? 0) || a.name.localeCompare(b.name))[0]!.id;
  }

  // ------------------------------------------------------------------ validation of references

  private async assertLinks(orgId: string, b: { relatedInvoiceId?: string | null; relatedSalesOrderId?: string | null; projectId?: string | null; licenseId?: string | null; hostingSubscriptionId?: string | null }) {
    const db = this.prisma.tenant(orgId);
    const checks: [string | null | undefined, string, () => Promise<unknown>][] = [
      [b.relatedInvoiceId, 'Invoice', () => db.invoice.findFirst({ where: { id: b.relatedInvoiceId! }, select: { id: true } })],
      [b.relatedSalesOrderId, 'Sales order', () => db.salesOrder.findFirst({ where: { id: b.relatedSalesOrderId! }, select: { id: true } })],
      [b.projectId, 'Project', () => db.project.findFirst({ where: { id: b.projectId! }, select: { id: true } })],
      [b.licenseId, 'License', () => db.license.findFirst({ where: { id: b.licenseId! }, select: { id: true } })],
      [b.hostingSubscriptionId, 'Hosting subscription', () => db.hostingSubscription.findFirst({ where: { id: b.hostingSubscriptionId! }, select: { id: true } })],
    ];
    for (const [value, label, find] of checks) if (value && !(await find())) throw notFound(label);
  }

  // ------------------------------------------------------------------ list / stats

  async list(ctx: AuthContext, q: TicketListQuery) {
    await this.sla.sweepIfStale(ctx.orgId);
    const db = this.prisma.tenant(ctx.orgId);
    const now = new Date();
    const and: Prisma.TicketWhereInput[] = [];
    if (q.status === 'active') and.push({ status: { in: [...ACTIVE_STATUSES] as never } });
    else if (q.status) and.push({ status: q.status });
    if (q.priority) and.push({ priority: q.priority });
    if (q.departmentId) and.push({ departmentId: q.departmentId });
    if (q.contactId) and.push({ contactId: q.contactId });
    if (q.source) and.push({ source: q.source });
    if (q.assignee === 'mine') and.push({ assigneeId: ctx.userId ?? '__none__' });
    else if (q.assignee === 'unassigned') and.push({ assigneeId: null });
    else if (q.assignee) and.push({ assigneeId: q.assignee });
    if (q.sla) and.push({ id: { in: await this.sla.idsInState(ctx.orgId, q.sla, now) } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ number: contains }, { subject: contains }, { requesterName: contains }, { requesterEmail: contains }, { contact: { name: contains } }] });
    }
    const where: Prisma.TicketWhereInput = { AND: and };
    const [sortKey, sortDir] = (q.sort && SORTS.has(q.sort.split(':')[0]!) ? q.sort : 'lastActivityAt:desc').split(':') as [string, 'asc' | 'desc'];
    const [rows, total] = await Promise.all([
      db.ticket.findMany({ where, include: LIST_INCLUDE, orderBy: [{ [sortKey]: sortDir }, { id: 'desc' }], ...skipTake(q as PageQuery) }),
      db.ticket.count({ where }),
    ]);
    return paged(rows.map((r) => this.shape(r, now)), total, q as PageQuery);
  }

  /** Counters for the quick-filter tabs. */
  async stats(ctx: AuthContext) {
    await this.sla.sweepIfStale(ctx.orgId);
    const db = this.prisma.tenant(ctx.orgId);
    const active = { status: { in: [...ACTIVE_STATUSES] as never } };
    const [open, mine, unassigned, urgent, pending, onHold, breached, atRisk] = await Promise.all([
      db.ticket.count({ where: active }),
      db.ticket.count({ where: { ...active, assigneeId: ctx.userId ?? '__none__' } }),
      db.ticket.count({ where: { ...active, assigneeId: null } }),
      db.ticket.count({ where: { ...active, priority: 'URGENT' } }),
      db.ticket.count({ where: { status: 'PENDING' } }),
      db.ticket.count({ where: { status: 'ON_HOLD' } }),
      this.sla.idsInState(ctx.orgId, 'breached').then((ids) => db.ticket.count({ where: { id: { in: ids }, ...active } })),
      this.sla.idsInState(ctx.orgId, 'atRisk').then((ids) => ids.length),
    ]);
    return { open, mine, unassigned, urgent, pending, onHold, breached, atRisk };
  }

  // ------------------------------------------------------------------ detail

  private async authors(orgId: string, messages: { authorUserId: string | null; authorContactId: string | null }[]) {
    const userIds = [...new Set(messages.map((m) => m.authorUserId).filter((x): x is string => !!x))];
    const contactIds = [...new Set(messages.map((m) => m.authorContactId).filter((x): x is string => !!x))];
    const [users, contacts] = await Promise.all([
      userIds.length ? this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
      contactIds.length ? this.prisma.tenant(orgId).contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, name: true } }) : [],
    ]);
    return { users: new Map(users.map((u) => [u.id, u.name])), contacts: new Map(contacts.map((c) => [c.id, c.name])) };
  }

  private async linkSummaries(ctx: AuthContext, t: { relatedInvoiceId: string | null; relatedSalesOrderId: string | null; projectId: string | null; licenseId: string | null; hostingSubscriptionId: string | null }) {
    const db = this.prisma.tenant(ctx.orgId);
    const gate = (key: PermissionKey) => can(ctx, key);
    const [invoice, salesOrder, project, license, hosting] = await Promise.all([
      t.relatedInvoiceId && gate('invoice:read') ? db.invoice.findFirst({ where: { id: t.relatedInvoiceId }, select: { id: true, number: true, status: true, currencyCode: true, total: true, balanceDue: true } }) : null,
      t.relatedSalesOrderId && gate('sales_order:read') ? db.salesOrder.findFirst({ where: { id: t.relatedSalesOrderId }, select: { id: true, number: true, status: true } }) : null,
      t.projectId && gate('project:read') ? db.project.findFirst({ where: { id: t.projectId }, select: { id: true, code: true, name: true, status: true } }) : null,
      t.licenseId && gate('license:read') ? db.license.findFirst({ where: { id: t.licenseId }, select: { id: true, key: true, status: true, supportUntil: true } }) : null,
      t.hostingSubscriptionId && gate('hosting:read') ? db.hostingSubscription.findFirst({ where: { id: t.hostingSubscriptionId }, select: { id: true, number: true, status: true } }) : null,
    ]);
    return {
      invoice: invoice ? { ...invoice, total: invoice.total.toFixed(4), balanceDue: invoice.balanceDue.toFixed(4) } : t.relatedInvoiceId ? { id: t.relatedInvoiceId } : null,
      salesOrder: salesOrder ?? (t.relatedSalesOrderId ? { id: t.relatedSalesOrderId } : null),
      project: project ?? (t.projectId ? { id: t.projectId } : null),
      license: license ? { id: license.id, status: license.status, supportUntil: license.supportUntil, keyTail: license.key.slice(-6) } : t.licenseId ? { id: t.licenseId } : null,
      hosting: hosting ?? (t.hostingSubscriptionId ? { id: t.hostingSubscriptionId } : null),
    };
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const now = new Date();
    const load = () =>
      db.ticket.findUnique({
        where: { id },
        include: { ...LIST_INCLUDE, slaPolicy: { select: { id: true, name: true, priority: true, firstResponseMinutes: true, resolutionMinutes: true, businessHoursOnly: true } }, messages: { orderBy: { createdAt: 'asc' } } },
      });
    let row = await load();
    if (!row) throw notFound('Ticket');
    // Tickets raised from the Client Hub are created without SLA targets: attach the policy of their priority now.
    if (!row.slaPolicyId && !row.firstResponseDueAt && !row.resolutionDueAt && !isFinal(row.status)) {
      const targets = await this.sla.targetsFor(ctx.orgId, row.priority, row.createdAt, readSlaMeta(row.customFields).pausedMs);
      if (targets.slaPolicyId) {
        await db.ticket.updateMany({ where: { id, slaPolicyId: null }, data: targets });
        row = (await load()) ?? row; // reload so the policy and the due dates come back together
      }
    }
    const { messages, slaPolicy, ...ticket } = row;
    const names = await this.authors(ctx.orgId, messages);
    const shaped = this.shape(ticket, now);
    return {
      ...shaped,
      slaPolicy,
      links: await this.linkSummaries(ctx, ticket),
      messages: messages.map((m) => ({
        id: m.id,
        authorType: m.authorType,
        isInternal: m.isInternal,
        channel: m.channel,
        createdAt: m.createdAt,
        emailLogId: m.emailLogId,
        body: m.authorType === 'SYSTEM' ? '' : m.body,
        event: m.authorType === 'SYSTEM' ? safeEvent(m.body) : null,
        author:
          m.authorType === 'AGENT' && m.authorUserId
            ? { id: m.authorUserId, name: names.users.get(m.authorUserId) ?? null }
            : m.authorType === 'CONTACT'
              ? { id: m.authorContactId, name: (m.authorContactId && names.contacts.get(m.authorContactId)) || ticket.requesterName || ticket.contact?.name || ticket.requesterEmail || null }
              : m.authorUserId
                ? { id: m.authorUserId, name: names.users.get(m.authorUserId) ?? null }
                : null,
      })),
    };
  }

  // ------------------------------------------------------------------ create

  async create(ctx: AuthContext, b: TicketCreate, now = new Date()) {
    const db = this.prisma.tenant(ctx.orgId);
    const contact = b.contactId ? await db.contact.findFirst({ where: { id: b.contactId, deletedAt: null }, select: { id: true, name: true, email: true } }) : null;
    if (b.contactId && !contact) throw notFound('Customer');
    if (b.departmentId && !(await db.supportDepartment.findFirst({ where: { id: b.departmentId, isActive: true }, select: { id: true } }))) throw notFound('Department');
    await this.assertLinks(ctx.orgId, b);
    if ((b.assigneeId || b.autoAssign) && !can(ctx, 'ticket:assign')) throw forbidden('MISSING_PERMISSION', 'Missing permission: ticket:assign');
    if (b.assigneeId) await this.assertAssignable(ctx.orgId, b.assigneeId);
    const assigneeId = b.assigneeId ?? (b.autoAssign && b.departmentId ? await this.leastBusyMember(ctx.orgId, b.departmentId) : null);
    const targets = await this.sla.targetsFor(ctx.orgId, b.priority, now);
    const requesterName = b.requesterName ?? contact?.name;
    const requesterEmail = b.requesterEmail ?? contact?.email ?? undefined;

    const ticket = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'TICKET', now);
      return tx.ticket.create({
        data: {
          number,
          subject: b.subject,
          status: 'OPEN',
          priority: b.priority,
          source: b.source,
          departmentId: b.departmentId,
          contactId: contact?.id,
          requesterName,
          requesterEmail,
          assigneeId: assigneeId ?? undefined,
          tags: [...new Set(b.tags)],
          relatedInvoiceId: b.relatedInvoiceId,
          relatedSalesOrderId: b.relatedSalesOrderId,
          projectId: b.projectId,
          licenseId: b.licenseId,
          hostingSubscriptionId: b.hostingSubscriptionId,
          ...targets,
          lastActivityAt: now,
          createdAt: now,
          messages: b.message ? { create: { authorType: 'CONTACT', authorContactId: contact?.id, isInternal: false, body: b.message, channel: b.source } } : undefined,
        } as never,
        select: { id: true, number: true },
      });
    });
    await this.webhooks.emit(ctx.orgId, 'ticket.created', { ticketId: ticket.id, number: ticket.number, contactId: contact?.id ?? null, licenseId: b.licenseId ?? null, hostingSubscriptionId: b.hostingSubscriptionId ?? null }, `ticket.created:${ticket.id}`);
    return this.get(ctx, ticket.id);
  }

  // ------------------------------------------------------------------ update (fields, status, priority)

  async update(ctx: AuthContext, id: string, b: TicketPatch, now = new Date()) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.ticket.findUnique({ where: { id } });
    if (!cur) throw notFound('Ticket');
    const data: Record<string, unknown> = {};
    const events: TicketEvent[] = [];

    if (b.subject !== undefined) data.subject = b.subject;
    if (b.tags !== undefined) data.tags = [...new Set(b.tags)];
    if (b.requesterName !== undefined) data.requesterName = b.requesterName;
    if (b.requesterEmail !== undefined) data.requesterEmail = b.requesterEmail;
    for (const k of ['relatedInvoiceId', 'relatedSalesOrderId', 'projectId', 'licenseId', 'hostingSubscriptionId'] as const) if (b[k] !== undefined) data[k] = b[k];
    await this.assertLinks(ctx.orgId, b);

    if (b.contactId !== undefined) {
      if (b.contactId) {
        const c = await db.contact.findFirst({ where: { id: b.contactId, deletedAt: null }, select: { id: true, name: true, email: true } });
        if (!c) throw notFound('Customer');
        if (b.requesterName === undefined && !cur.requesterName) data.requesterName = c.name;
        if (b.requesterEmail === undefined && !cur.requesterEmail && c.email) data.requesterEmail = c.email;
      }
      data.contactId = b.contactId;
    }

    if (b.departmentId !== undefined && b.departmentId !== cur.departmentId) {
      let toName: string | null = null;
      if (b.departmentId) {
        const d = await db.supportDepartment.findFirst({ where: { id: b.departmentId, isActive: true }, select: { name: true } });
        if (!d) throw notFound('Department');
        toName = d.name;
      }
      const fromName = cur.departmentId ? ((await db.supportDepartment.findFirst({ where: { id: cur.departmentId }, select: { name: true } }))?.name ?? null) : null;
      data.departmentId = b.departmentId;
      events.push({ event: 'department', from: fromName, to: toName });
    }

    // Status first: it owns the lifecycle timestamps and the SLA pause accounting.
    let state = this.lifecycleOf(cur);
    if (b.status && b.status !== cur.status) {
      state = transition(state, b.status, now);
      events.push({ event: 'status', from: cur.status, to: b.status });
    }
    let slaPolicyId = cur.slaPolicyId;
    let priorityChanged = false;
    if (b.priority && b.priority !== cur.priority) {
      priorityChanged = true;
      events.push({ event: 'priority', from: cur.priority, to: b.priority });
      data.priority = b.priority;
      const targets = await this.sla.targetsFor(ctx.orgId, b.priority, cur.createdAt, state.sla.pausedMs);
      slaPolicyId = targets.slaPolicyId;
      state = { ...state, firstResponseDueAt: targets.firstResponseDueAt, resolutionDueAt: targets.resolutionDueAt };
    }

    const next = {
      ...cur,
      ...data,
      status: state.status,
      resolvedAt: state.resolvedAt,
      closedAt: state.closedAt,
      firstResponseDueAt: state.firstResponseDueAt,
      resolutionDueAt: state.resolutionDueAt,
      customFields: writeSlaMeta(cur.customFields, state.sla),
    } as SlaTicketRow & { customFields: unknown };
    const ev = this.sla.evaluate(next as SlaTicketRow, now);
    Object.assign(data, {
      status: state.status,
      resolvedAt: state.resolvedAt,
      closedAt: state.closedAt,
      firstResponseDueAt: state.firstResponseDueAt,
      resolutionDueAt: state.resolutionDueAt,
      slaPolicyId,
      customFields: next.customFields,
      // A priority change re-judges the ticket against its new targets; otherwise a breach stays recorded.
      slaBreached: priorityChanged ? ev.breached : cur.slaBreached || ev.breached,
      lastActivityAt: now,
    });

    const justFinal = b.status && isFinal(b.status) && !isFinal(cur.status);
    await db.$transaction(async (tx) => {
      const res = await tx.ticket.updateMany({ where: { id, updatedAt: cur.updatedAt }, data: data as never });
      if (res.count === 0) throw conflict('TICKET_CHANGED', 'The ticket was changed by someone else. Reload and try again.');
      if (events.length) await tx.ticketMessage.createMany({ data: events.map((e) => ({ ticketId: id, authorType: 'SYSTEM' as const, authorUserId: ctx.userId, isInternal: true, body: JSON.stringify(e) })) });
    });
    if (justFinal) await this.emitResolved(ctx.orgId, id, cur.number, cur.contactId, state.resolvedAt ?? now);
    return this.get(ctx, id);
  }

  private emitResolved(orgId: string, id: string, number: string, contactId: string | null, at: Date) {
    return this.webhooks.emit(orgId, 'ticket.resolved', { ticketId: id, number, contactId }, `ticket.resolved:${id}:${at.getTime()}`);
  }

  async assign(ctx: AuthContext, id: string, assigneeId: string | null, now = new Date()) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.ticket.findUnique({ where: { id }, select: { id: true, assigneeId: true } });
    if (!cur) throw notFound('Ticket');
    if (cur.assigneeId === assigneeId) return this.get(ctx, id);
    if (assigneeId) await this.assertAssignable(ctx.orgId, assigneeId);
    const names = await this.prisma.user.findMany({ where: { id: { in: [cur.assigneeId, assigneeId].filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const nm = (uid: string | null) => (uid ? { id: uid, name: names.find((n) => n.id === uid)?.name ?? '' } : null);
    await db.$transaction(async (tx) => {
      await tx.ticket.update({ where: { id }, data: { assigneeId, lastActivityAt: now } });
      await tx.ticketMessage.create({ data: { ticketId: id, authorType: 'SYSTEM', authorUserId: ctx.userId, isInternal: true, body: JSON.stringify({ event: 'assignee', from: nm(cur.assigneeId), to: nm(assigneeId) } satisfies TicketEvent) } });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.ticket.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Ticket');
    await db.ticket.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ agent messages

  async addMessage(ctx: AuthContext, id: string, b: z.infer<typeof ticketMessageBody>, now = new Date()) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.ticket.findUnique({ where: { id }, include: { contact: { select: { id: true, name: true, email: true } } } });
    if (!cur) throw notFound('Ticket');
    if (b.status && !can(ctx, 'ticket:update')) throw forbidden('MISSING_PERMISSION', 'Missing permission: ticket:update');
    if (!b.isInternal && cur.status === 'CLOSED') throw conflict('TICKET_CLOSED', 'This ticket is closed. Reopen it before replying to the customer.');

    const agent = ctx.userId ? await this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }) : null;
    const events: TicketEvent[] = [];
    const patch: Record<string, unknown> = { lastActivityAt: now };
    let guarded = false;
    let state = this.lifecycleOf(cur);
    if (b.status && b.status !== cur.status) {
      state = transition(state, b.status, now);
      events.push({ event: 'status', from: cur.status, to: b.status });
      const ev = this.sla.evaluate({ ...cur, status: state.status, resolvedAt: state.resolvedAt, firstResponseDueAt: state.firstResponseDueAt, resolutionDueAt: state.resolutionDueAt, customFields: writeSlaMeta(cur.customFields, state.sla), firstRespondedAt: cur.firstRespondedAt ?? (b.isInternal ? null : now) }, now);
      Object.assign(patch, { status: state.status, resolvedAt: state.resolvedAt, closedAt: state.closedAt, firstResponseDueAt: state.firstResponseDueAt, resolutionDueAt: state.resolutionDueAt, customFields: writeSlaMeta(cur.customFields, state.sla), slaBreached: cur.slaBreached || ev.breached });
      guarded = true;
    }
    // Only a public reply counts as the first response; internal notes never stop the clock.
    const firstResponse = !b.isInternal && cur.firstRespondedAt === null;
    if (firstResponse) patch.firstRespondedAt = now;

    const message = await db.$transaction(async (tx) => {
      const m = await tx.ticketMessage.create({ data: { ticketId: id, authorType: 'AGENT', authorUserId: ctx.userId, isInternal: b.isInternal, body: b.body, channel: 'WEB', createdAt: now } });
      const res = await tx.ticket.updateMany({ where: guarded ? { id, updatedAt: cur.updatedAt } : { id }, data: patch as never });
      if (res.count === 0) throw conflict('TICKET_CHANGED', 'The ticket was changed by someone else. Reload and try again.');
      if (events.length) await tx.ticketMessage.createMany({ data: events.map((e) => ({ ticketId: id, authorType: 'SYSTEM' as const, authorUserId: ctx.userId, isInternal: true, body: JSON.stringify(e), createdAt: new Date(now.getTime() + 1) })) });
      return m;
    });
    if (b.status && isFinal(b.status) && !isFinal(cur.status)) await this.emitResolved(ctx.orgId, id, cur.number, cur.contactId, state.resolvedAt ?? now);

    // Public replies are e-mailed to the requester; internal notes NEVER leave the system.
    let emailed = false;
    const to = cur.requesterEmail ?? cur.contact?.email ?? null;
    if (!b.isInternal && to) {
      const org = await this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } });
      const agentName = agent?.name ?? 'Support';
      const logId = await this.mail.enqueue({
        organizationId: ctx.orgId,
        to,
        templateKey: 'ticket.reply',
        vars: { ticket: { number: cur.number, subject: cur.subject, status: cur.status }, message: { body: b.body }, agent: { name: agentName }, org: { name: org?.name ?? '' }, contact: { name: cur.contact?.name ?? cur.requesterName ?? '' } },
        subject: `[${cur.number}] ${cur.subject}`,
        text: `${b.body}\n\n-- ${agentName}, ${org?.name ?? ''}`,
        entityType: 'Ticket',
        entityId: id,
      });
      await db.ticketMessage.updateMany({ where: { id: message.id }, data: { emailLogId: logId } as never }).catch((e: Error) => this.logger.warn(`could not link e-mail log: ${e.message}`));
      emailed = true;
    }
    return { id, messageId: message.id, isInternal: message.isInternal, createdAt: message.createdAt, emailed, ticket: await this.get(ctx, id) };
  }

  // ------------------------------------------------------------------ Client Hub (requester side)

  private hubScope(ctx: AuthContext): string[] {
    if (!ctx.contactIds) throw forbidden('CLIENT_ONLY', 'The client hub is only available to customer accounts');
    return [...ctx.contactIds];
  }

  /** The customer's view of one of their tickets: public messages only, nothing internal, no agent ids. */
  async hubGet(ctx: AuthContext, id: string) {
    const ids = this.hubScope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const t = await db.ticket.findFirst({
      where: { id, contactId: { in: ids } },
      select: {
        id: true, number: true, subject: true, status: true, priority: true, licenseId: true, hostingSubscriptionId: true,
        createdAt: true, lastActivityAt: true, resolvedAt: true, satisfactionRating: true, requesterName: true,
        messages: { where: { isInternal: false, authorType: { in: ['AGENT', 'CONTACT'] } }, orderBy: { createdAt: 'asc' }, select: { id: true, authorType: true, authorUserId: true, body: true, channel: true, createdAt: true } },
      },
    });
    if (!t) throw notFound('Ticket');
    const agentIds = [...new Set(t.messages.map((m) => m.authorUserId).filter((x): x is string => !!x))];
    const users = agentIds.length ? await this.prisma.user.findMany({ where: { id: { in: agentIds } }, select: { id: true, name: true } }) : [];
    const { messages, requesterName, ...rest } = t;
    return {
      ...rest,
      canReply: t.status !== 'CLOSED',
      canRate: isFinal(t.status),
      messages: messages.map((m) => ({
        id: m.id,
        fromCustomer: m.authorType === 'CONTACT',
        authorName: m.authorType === 'CONTACT' ? (requesterName ?? null) : (users.find((u) => u.id === m.authorUserId)?.name ?? null),
        body: m.body,
        createdAt: m.createdAt,
      })),
    };
  }

  /** A customer reply: appended to the thread and the ticket is reopened when it was waiting on them or resolved. */
  async hubReply(ctx: AuthContext, id: string, b: z.infer<typeof hubReplyBody>, now = new Date()) {
    const ids = this.hubScope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.ticket.findFirst({ where: { id, contactId: { in: ids } } });
    if (!cur) throw notFound('Ticket');
    if (cur.status === 'CLOSED') throw conflict('TICKET_CLOSED', 'This ticket is closed. Please open a new ticket.');

    const patch: Record<string, unknown> = { lastActivityAt: now };
    const events: TicketEvent[] = [];
    const reopen = cur.status === 'RESOLVED' || cur.status === 'PENDING' || cur.status === 'ON_HOLD';
    if (reopen) {
      const state = transition(this.lifecycleOf(cur), 'OPEN', now);
      Object.assign(patch, { status: 'OPEN', resolvedAt: state.resolvedAt, closedAt: state.closedAt, firstResponseDueAt: state.firstResponseDueAt, resolutionDueAt: state.resolutionDueAt, customFields: writeSlaMeta(cur.customFields, state.sla) });
      events.push({ event: 'status', from: cur.status, to: 'OPEN', by: 'customer' });
    }
    const m = await db.$transaction(async (tx) => {
      const msg = await tx.ticketMessage.create({ data: { ticketId: id, authorType: 'CONTACT', authorContactId: cur.contactId, isInternal: false, body: b.body, channel: 'PORTAL', createdAt: now }, select: { id: true, createdAt: true } });
      const res = await tx.ticket.updateMany({ where: reopen ? { id, status: cur.status } : { id }, data: patch as never });
      if (res.count === 0) throw conflict('TICKET_CHANGED', 'The ticket was changed. Reload and try again.');
      if (events.length) await tx.ticketMessage.createMany({ data: events.map((e) => ({ ticketId: id, authorType: 'SYSTEM' as const, isInternal: true, body: JSON.stringify(e), createdAt: new Date(now.getTime() + 1) })) });
      return msg;
    });
    return { id, messageId: m.id, createdAt: m.createdAt, reopened: reopen, status: reopen ? 'OPEN' : cur.status };
  }

  async hubRate(ctx: AuthContext, id: string, rating: number) {
    const ids = this.hubScope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.ticket.findFirst({ where: { id, contactId: { in: ids } }, select: { status: true } });
    if (!cur) throw notFound('Ticket');
    if (!isFinal(cur.status)) throw conflict('TICKET_NOT_RESOLVED', 'You can rate a ticket once it has been resolved');
    await db.ticket.updateMany({ where: { id, contactId: { in: ids } }, data: { satisfactionRating: rating } });
    return { id, satisfactionRating: rating };
  }
}

function safeEvent(body: string): TicketEvent | null {
  try {
    const v = JSON.parse(body) as TicketEvent;
    return v && typeof v === 'object' && 'event' in v ? v : null;
  } catch {
    return null;
  }
}
