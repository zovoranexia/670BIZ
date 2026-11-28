import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { can } from '../crm/contacts.service.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MessageDeliveryService } from './delivery.service.js';
import { renderHtml, renderText, sampleVars, TEMPLATE_VARIABLES, type Vars } from './render.js';

export const SMS_NOT_CONFIGURED = 'No SMS provider is configured for this installation, so SMS messages cannot be sent';

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: MessageDeliveryService,
  ) {}

  capabilities() {
    return { email: true, sms: this.delivery.smsAvailable(), variables: TEMPLATE_VARIABLES.map((v) => v.key) };
  }

  async list(ctx: AuthContext, q: PageQuery & { channel?: 'EMAIL' | 'SMS'; active?: boolean }) {
    const and: Prisma.MessageTemplateWhereInput[] = [];
    if (q.channel) and.push({ channel: q.channel });
    if (q.active !== undefined) and.push({ isActive: q.active });
    if (q.q) and.push({ OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { subject: { contains: q.q, mode: 'insensitive' } }] });
    const where = { AND: and };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.messageTemplate.findMany({ where, orderBy: [{ isSystem: 'asc' }, { name: 'asc' }, { id: 'asc' }], include: { _count: { select: { campaigns: true } } }, ...skipTake(q) }),
      db.messageTemplate.count({ where }),
    ]);
    return paged(items, total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const t = await this.prisma.tenant(ctx.orgId).messageTemplate.findUnique({ where: { id }, include: { _count: { select: { campaigns: true } } } });
    if (!t) throw notFound('Message template');
    return t;
  }

  async create(ctx: AuthContext, b: { name: string; channel: 'EMAIL' | 'SMS'; locale: string; subject?: string | null; body: string; isActive: boolean }) {
    return this.prisma.tenant(ctx.orgId).messageTemplate.create({
      data: { name: b.name, channel: b.channel, locale: b.locale, subject: b.channel === 'EMAIL' ? (b.subject ?? null) : null, body: b.body, isActive: b.isActive, isSystem: false } as never,
    });
  }

  async update(ctx: AuthContext, id: string, b: { name?: string; locale?: string; subject?: string | null; body?: string; isActive?: boolean }) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.messageTemplate.findUnique({ where: { id } });
    if (!cur) throw notFound('Message template');
    if (cur.channel === 'EMAIL' && b.subject !== undefined && !b.subject?.trim()) throw badRequest('SUBJECT_REQUIRED', 'An e-mail template needs a subject');
    if (cur.channel === 'SMS' && b.body !== undefined && b.body.length > 1600) throw badRequest('BODY_TOO_LONG', 'SMS templates are limited to 1600 characters');
    // System templates keep their key/locale (other modules look them up by key); everything else is editable.
    const data: Record<string, unknown> = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.body !== undefined) data.body = b.body;
    if (b.isActive !== undefined) data.isActive = b.isActive;
    if (b.subject !== undefined && cur.channel === 'EMAIL') data.subject = b.subject;
    if (b.locale !== undefined) {
      if (cur.isSystem) throw conflict('SYSTEM_TEMPLATE', 'The language of a system template cannot be changed');
      data.locale = b.locale;
    }
    return db.messageTemplate.update({ where: { id }, data: data as never });
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const t = await db.messageTemplate.findUnique({ where: { id }, include: { _count: { select: { campaigns: true, sequenceSteps: true, reminderRules: true } } } });
    if (!t) throw notFound('Message template');
    if (t.isSystem) throw conflict('SYSTEM_TEMPLATE', 'System templates cannot be deleted; deactivate them instead');
    const used = t._count.campaigns + t._count.sequenceSteps + t._count.reminderRules;
    if (used) throw conflict('TEMPLATE_IN_USE', 'This template is used by campaigns or automations; deactivate it instead of deleting it');
    await db.messageTemplate.delete({ where: { id } });
  }

  /** Renders unsaved template text with sample data, or with a real contact's data. */
  async preview(ctx: AuthContext, b: { channel: 'EMAIL' | 'SMS'; subject?: string | null; body: string; contactId?: string }) {
    const org = await this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } });
    let vars: Vars = sampleVars(org?.name ?? undefined);
    if (b.contactId) {
      // A real contact's data is shown: the caller needs contact:read, and supplier-only rows follow the contact list's rule.
      if (!can(ctx, 'contact:read')) throw forbidden('MISSING_PERMISSION', 'Missing permission: contact:read');
      const c = await this.prisma.tenant(ctx.orgId).contact.findFirst({ where: { id: b.contactId, deletedAt: null }, include: { company: { select: { name: true } } } });
      if (!c || (c.isSupplier && !c.isCustomer && !can(ctx, 'supplier:read'))) throw notFound('Contact');
      vars = { ...vars, contact: contactVars(c) };
    }
    return {
      subject: b.channel === 'EMAIL' ? renderText(b.subject ?? '', vars) : null,
      text: renderText(b.body, vars),
      html: b.channel === 'EMAIL' ? renderHtml(b.body, vars) : null,
      segments: b.channel === 'SMS' ? Math.max(1, Math.ceil(renderText(b.body, vars).length / 160)) : null,
    };
  }

  /** Sends the (possibly unsaved) template to the signed-in user's own address. */
  async testSend(ctx: AuthContext, b: { channel: 'EMAIL' | 'SMS'; subject?: string | null; body: string }) {
    if (b.channel === 'SMS') throw unprocessable('SMS_NOT_CONFIGURED', SMS_NOT_CONFIGURED);
    if (!ctx.userId) throw badRequest('USER_REQUIRED', 'A test send goes to the signed-in user; API keys cannot send tests');
    if (!b.subject?.trim()) throw badRequest('SUBJECT_REQUIRED', 'An e-mail needs a subject');
    const user = await this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { email: true, name: true } });
    if (!user) throw notFound('User');
    const org = await this.prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } });
    const vars = sampleVars(org?.name ?? undefined);
    const res = await this.delivery.enqueueEmail({
      organizationId: ctx.orgId,
      to: user.email,
      subject: `[Test] ${renderText(b.subject, vars).replace(/[\r\n]+/g, ' ').trim()}`,
      text: `${renderText(b.body, vars)}\n\n--\nThis is a test message. Variables were filled with sample data.`,
      html: `${renderHtml(b.body, vars)}<br><br>--<br>This is a test message. Variables were filled with sample data.`,
      templateKey: 'template-test',
      entityType: 'MessageTemplate',
      entityId: ctx.userId,
    });
    if (!res.queued) throw unprocessable('QUEUE_UNAVAILABLE', 'The mail queue is unavailable right now; try again shortly');
    return { sent: true, to: user.email, emailLogId: res.emailLogId };
  }
}

export function contactVars(c: { name: string; firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null; mobile?: string | null; type?: string; company?: { name: string } | null }) {
  return {
    name: c.name,
    firstName: c.firstName ?? c.name.split(' ')[0] ?? '',
    lastName: c.lastName ?? '',
    email: c.email ?? '',
    phone: c.mobile ?? c.phone ?? '',
    company: c.type === 'COMPANY' ? c.name : (c.company?.name ?? ''),
  };
}
