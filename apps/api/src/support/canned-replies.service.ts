import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, forbidden, notFound } from '../common/errors.js';
import { paged, skipTake } from '../common/pagination.js';
import { can } from '../crm/contacts.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { cannedBody, cannedPatch, cannedQuery, cannedRender } from './support.schemas.js';

/** Variables a canned reply may use. Unknown placeholders are left untouched and reported. */
export const CANNED_VARIABLES = ['ticket.number', 'ticket.subject', 'ticket.status', 'ticket.priority', 'contact.name', 'contact.email', 'agent.name', 'agent.email', 'org.name', 'date.today'] as const;

const SAMPLE: Record<string, string> = {
  'ticket.number': 'TCK-00042',
  'ticket.subject': 'Cannot download my invoice',
  'ticket.status': 'OPEN',
  'ticket.priority': 'MEDIUM',
  'contact.name': 'Maria da Silva',
  'contact.email': 'maria@example.com',
  'agent.name': 'Sol Support',
  'agent.email': 'support@example.com',
  'org.name': 'Your company',
  'date.today': new Date().toISOString().slice(0, 10),
};

/** Today's calendar date (YYYY-MM-DD) in the organization's time zone; an unknown zone falls back to UTC. */
function todayIn(timezone: string | null | undefined): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Replaces `{{a.b}}` placeholders from `vars`; placeholders without a value stay visible so the agent notices them. */
export function renderCanned(body: string, vars: Record<string, string>): { body: string; unknown: string[] } {
  const unknown = new Set<string>();
  const out = body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key: string) => {
    const v = vars[key];
    if (v === undefined) {
      unknown.add(key);
      return whole;
    }
    return v;
  });
  return { body: out, unknown: [...unknown] };
}

@Injectable()
export class CannedRepliesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Shared replies, plus the caller's own private ones. */
  private visible(ctx: AuthContext): Prisma.CannedReplyWhereInput {
    return { OR: [{ isShared: true }, { createdById: ctx.userId ?? '__none__' }] };
  }

  async list(ctx: AuthContext, q: z.infer<typeof cannedQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const and: Prisma.CannedReplyWhereInput[] = [this.visible(ctx)];
    if (q.departmentId) and.push({ OR: [{ departmentId: q.departmentId }, { departmentId: null }] });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ title: contains }, { shortcut: contains }, { body: contains }] });
    }
    const where = { AND: and };
    const [items, total] = await Promise.all([
      db.cannedReply.findMany({ where, orderBy: [{ title: 'asc' }, { id: 'asc' }], include: { department: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.cannedReply.count({ where }),
    ]);
    return { ...paged(items, total, q), variables: CANNED_VARIABLES };
  }

  private async checkDepartment(ctx: AuthContext, departmentId: string | null | undefined) {
    if (departmentId && !(await this.prisma.tenant(ctx.orgId).supportDepartment.findFirst({ where: { id: departmentId }, select: { id: true } }))) throw notFound('Department');
  }

  private async assertShortcutFree(ctx: AuthContext, shortcut: string | null | undefined, exceptId?: string) {
    if (!shortcut) return;
    const taken = await this.prisma.tenant(ctx.orgId).cannedReply.findFirst({ where: { shortcut, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true } });
    if (taken) throw conflict('SHORTCUT_EXISTS', `The shortcut ${shortcut} is already used by another canned reply`);
  }

  async create(ctx: AuthContext, b: z.infer<typeof cannedBody>) {
    await this.checkDepartment(ctx, b.departmentId);
    await this.assertShortcutFree(ctx, b.shortcut);
    return this.prisma.tenant(ctx.orgId).cannedReply.create({ data: { ...b, createdById: ctx.userId } as never });
  }

  /** Private replies belong to their author only; shared ones can be edited by anyone with canned_reply:manage. */
  private async editable(ctx: AuthContext, id: string) {
    const row = await this.prisma.tenant(ctx.orgId).cannedReply.findUnique({ where: { id } });
    if (!row) throw notFound('Canned reply');
    if (!row.isShared && row.createdById !== ctx.userId) throw notFound('Canned reply');
    return row;
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof cannedPatch>) {
    const cur = await this.editable(ctx, id);
    if (b.departmentId !== undefined) await this.checkDepartment(ctx, b.departmentId);
    if (b.shortcut !== undefined && b.shortcut !== cur.shortcut) await this.assertShortcutFree(ctx, b.shortcut, id);
    return this.prisma.tenant(ctx.orgId).cannedReply.update({ where: { id }, data: b });
  }

  async remove(ctx: AuthContext, id: string) {
    await this.editable(ctx, id);
    await this.prisma.tenant(ctx.orgId).cannedReply.delete({ where: { id } });
  }

  /** Variable values for a ticket (or sample values for a preview). */
  private async variables(ctx: AuthContext, ticketId: string | undefined): Promise<Record<string, string>> {
    const [agent, org] = await Promise.all([
      ctx.userId ? this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } }) : null,
      this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true, timezone: true } }),
    ]);
    const vars: Record<string, string> = { ...SAMPLE, 'date.today': todayIn(org?.timezone), 'org.name': org?.name ?? SAMPLE['org.name']! };
    if (agent) Object.assign(vars, { 'agent.name': agent.name, 'agent.email': agent.email });
    if (ticketId) {
      if (!can(ctx, 'ticket:read')) throw forbidden('MISSING_PERMISSION', 'Missing permission: ticket:read');
      const t = await this.prisma.tenant(ctx.orgId).ticket.findUnique({ where: { id: ticketId }, select: { number: true, subject: true, status: true, priority: true, requesterName: true, requesterEmail: true, contact: { select: { name: true, email: true } } } });
      if (!t) throw notFound('Ticket');
      Object.assign(vars, {
        'ticket.number': t.number,
        'ticket.subject': t.subject,
        'ticket.status': t.status,
        'ticket.priority': t.priority,
        'contact.name': t.contact?.name ?? t.requesterName ?? '',
        'contact.email': t.contact?.email ?? t.requesterEmail ?? '',
      });
    }
    return vars;
  }

  /** Renders a saved reply (`id`) or an unsaved draft (`body`) against a ticket, or against sample data. */
  async render(ctx: AuthContext, b: z.infer<typeof cannedRender>) {
    let body = b.body ?? '';
    if (b.id) {
      const row = await this.prisma.tenant(ctx.orgId).cannedReply.findUnique({ where: { id: b.id } });
      if (!row || (!row.isShared && row.createdById !== ctx.userId)) throw notFound('Canned reply');
      body = row.body;
    }
    return { ...renderCanned(body, await this.variables(ctx, b.ticketId)), sample: !b.ticketId };
  }
}
