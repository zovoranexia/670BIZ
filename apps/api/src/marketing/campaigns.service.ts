import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AudienceService, type Channel } from './audience.service.js';
import { MessageDeliveryService, type OutboundEmail } from './delivery.service.js';
import { audienceSchema, type AudienceFilter } from './marketing.schemas.js';
import { escapeHtml, renderHtml, renderText } from './render.js';
import { contactVars, SMS_NOT_CONFIGURED } from './templates.service.js';
import { UnsubscribeService } from './unsubscribe.service.js';

const BATCH = 200;
/** Above this many recipients the send request returns once recipients are created; delivery continues in the background. */
const INLINE_LIMIT = 500;
const SENT_LIKE = ['SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'UNSUBSCRIBED'] as const;
const EDITABLE: readonly string[] = ['DRAFT'];

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

@Injectable()
export class CampaignsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Campaigns');
  private timer?: NodeJS.Timeout;
  private readonly inflight = new Set<string>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly audience: AudienceService,
    private readonly delivery: MessageDeliveryService,
    private readonly unsub: UnsubscribeService,
  ) {}

  // ------------------------------------------------------------------ scheduler
  onModuleInit() {
    // Scheduled sends and crash recovery. Every claim below is atomic, so several API/worker processes can run this safely.
    if (this.env.NODE_ENV === 'test' || this.env.DISABLE_QUEUES) return;
    this.timer = setInterval(() => void this.tick().catch((e: Error) => this.logger.error(`tick failed: ${e.message}`)), 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Starts due scheduled campaigns, resumes interrupted sends and reconciles delivery results. Exposed for tests. */
  async tick(now = new Date()) {
    const due = await this.prisma.campaign.findMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, select: { id: true, organizationId: true }, take: 50 });
    let started = 0;
    for (const c of due) {
      try {
        await this.start(c.organizationId, c.id);
        started++;
      } catch (e) {
        this.logger.warn(`scheduled campaign ${c.id} not started: ${(e as Error).message}`);
      }
    }
    const sending = await this.prisma.campaign.findMany({ where: { status: 'SENDING' }, select: { id: true, organizationId: true }, take: 50 });
    for (const c of sending) {
      try {
        if (!this.inflight.has(c.id)) await this.dispatch(c.organizationId, c.id);
        await this.sync(c.organizationId, c.id);
      } catch (e) {
        this.logger.warn(`campaign ${c.id} resume failed: ${(e as Error).message}`);
      }
    }
    return { started, resumed: sending.length };
  }

  // ------------------------------------------------------------------ read
  async list(ctx: AuthContext, q: PageQuery & { status?: string; channel?: Channel }) {
    const and: Prisma.CampaignWhereInput[] = [];
    if (q.status) and.push({ status: q.status as never });
    if (q.channel) and.push({ channel: q.channel });
    if (q.q) and.push({ name: { contains: q.q, mode: 'insensitive' } });
    const where = { AND: and };
    const db = this.prisma.tenant(ctx.orgId);
    const [items, total] = await Promise.all([
      db.campaign.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { template: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.campaign.count({ where }),
    ]);
    return paged(items, total, q);
  }

  private async load(ctx: AuthContext, id: string) {
    const c = await this.prisma.tenant(ctx.orgId).campaign.findUnique({ where: { id }, include: { template: { select: { id: true, name: true, subject: true, body: true, channel: true } } } });
    if (!c) throw notFound('Campaign');
    return c;
  }

  async get(ctx: AuthContext, id: string) {
    const loaded = await this.load(ctx, id);
    if (loaded.status === 'SENDING' || loaded.failedCount > 0) await this.sync(ctx.orgId, id);
    const c = loaded.status === 'SENDING' || loaded.failedCount > 0 ? await this.load(ctx, id) : loaded;
    return { ...c, stats: await this.stats(id) };
  }

  private async stats(campaignId: string) {
    const groups = await this.prisma.campaignRecipient.groupBy({ by: ['status'], where: { campaignId }, _count: { _all: true } });
    const n = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
    const total = groups.reduce((a, g) => a + g._count._all, 0);
    return {
      total,
      queued: n('PENDING'),
      sent: SENT_LIKE.reduce((a, s) => a + n(s), 0),
      failed: n('FAILED'),
      unsubscribed: n('UNSUBSCRIBED'),
    };
  }

  async recipients(ctx: AuthContext, id: string, q: PageQuery & { status?: string }) {
    await this.load(ctx, id);
    await this.sync(ctx.orgId, id);
    const where: Prisma.CampaignRecipientWhereInput = {
      campaignId: id,
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }, { lead: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.campaignRecipient.findMany({ where, orderBy: [{ id: 'asc' }], include: { contact: { select: { id: true, name: true } }, lead: { select: { id: true, name: true } } }, ...skipTake(q) }),
      this.prisma.campaignRecipient.count({ where }),
    ]);
    return paged(items, total, q);
  }

  async audiencePreview(ctx: AuthContext, b: { channel: Channel; audience: AudienceFilter }) {
    await this.checkAudience(ctx.orgId, b.audience);
    const { recipients, stats } = await this.audience.resolve(ctx.orgId, b.channel, b.audience);
    return { ...stats, sample: recipients.slice(0, 5).map((r) => ({ kind: r.kind, id: r.id, name: r.name, address: r.address })) };
  }

  // ------------------------------------------------------------------ write
  private async checkAudience(orgId: string, a: AudienceFilter) {
    const db = this.prisma.tenant(orgId);
    if (a.customerGroupIds?.length) {
      const n = await db.customerGroup.count({ where: { id: { in: a.customerGroupIds } } });
      if (n !== new Set(a.customerGroupIds).size) throw badRequest('INVALID_GROUP', 'A selected customer group was not found');
    }
    if (a.leadStageIds?.length) {
      const n = await db.leadStage.count({ where: { id: { in: a.leadStageIds } } });
      if (n !== new Set(a.leadStageIds).size) throw badRequest('INVALID_STAGE', 'A selected lead stage was not found');
    }
  }

  private async checkTemplate(orgId: string, templateId: string | null | undefined, channel: Channel) {
    if (!templateId) return;
    const t = await this.prisma.tenant(orgId).messageTemplate.findUnique({ where: { id: templateId }, select: { channel: true, isActive: true } });
    if (!t) throw badRequest('INVALID_TEMPLATE', 'Message template not found');
    if (t.channel !== channel) throw badRequest('INVALID_TEMPLATE', `That template is for ${t.channel}, not ${channel}`);
    if (!t.isActive) throw badRequest('INVALID_TEMPLATE', 'That template is inactive');
  }

  async create(ctx: AuthContext, b: { name: string; channel: Channel; templateId?: string | null; subject?: string | null; body?: string | null; audience: AudienceFilter }) {
    await this.checkTemplate(ctx.orgId, b.templateId, b.channel);
    await this.checkAudience(ctx.orgId, b.audience);
    return this.prisma.tenant(ctx.orgId).campaign.create({
      data: { name: b.name, channel: b.channel, templateId: b.templateId ?? null, subject: b.channel === 'EMAIL' ? (b.subject ?? null) : null, body: b.body ?? null, audienceFilter: b.audience as Prisma.InputJsonValue, createdById: ctx.userId } as never,
    });
  }

  async update(ctx: AuthContext, id: string, b: { name?: string; templateId?: string | null; subject?: string | null; body?: string | null; audience?: AudienceFilter }) {
    const c = await this.load(ctx, id);
    if (!EDITABLE.includes(c.status)) throw conflict('CAMPAIGN_LOCKED', 'Only draft campaigns can be edited; unschedule it first');
    if (b.templateId !== undefined) await this.checkTemplate(ctx.orgId, b.templateId, c.channel);
    if (b.audience) await this.checkAudience(ctx.orgId, b.audience);
    const data: Record<string, unknown> = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.templateId !== undefined) data.templateId = b.templateId;
    if (b.subject !== undefined) data.subject = c.channel === 'EMAIL' ? b.subject : null;
    if (b.body !== undefined) data.body = b.body;
    if (b.audience) data.audienceFilter = b.audience as Prisma.InputJsonValue;
    // Guard on status in the WHERE so a concurrent send cannot be edited underneath.
    const res = await this.prisma.tenant(ctx.orgId).campaign.updateMany({ where: { id, status: 'DRAFT' }, data: data as never });
    if (!res.count) throw conflict('CAMPAIGN_LOCKED', 'Only draft campaigns can be edited');
    return this.load(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const c = await this.load(ctx, id);
    if (!['DRAFT', 'CANCELLED'].includes(c.status)) throw conflict('CAMPAIGN_LOCKED', 'Only draft campaigns can be deleted; sent campaigns are kept as a record');
    const res = await this.prisma.tenant(ctx.orgId).campaign.deleteMany({ where: { id, status: { in: ['DRAFT', 'CANCELLED'] } } });
    if (!res.count) throw conflict('CAMPAIGN_LOCKED', 'Only draft campaigns can be deleted');
  }

  async duplicate(ctx: AuthContext, id: string) {
    const c = await this.load(ctx, id);
    return this.prisma.tenant(ctx.orgId).campaign.create({
      data: { name: `${c.name} (copy)`.slice(0, 150), channel: c.channel, templateId: c.templateId, subject: c.subject, body: c.body, audienceFilter: (c.audienceFilter ?? { scope: 'CUSTOMERS' }) as Prisma.InputJsonValue, createdById: ctx.userId } as never,
    });
  }

  async unschedule(ctx: AuthContext, id: string) {
    await this.load(ctx, id);
    const res = await this.prisma.tenant(ctx.orgId).campaign.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'DRAFT', scheduledAt: null } });
    if (!res.count) throw conflict('CAMPAIGN_NOT_SCHEDULED', 'Only scheduled campaigns can be unscheduled');
    return this.load(ctx, id);
  }

  // ------------------------------------------------------------------ send
  private content(c: { channel: Channel; subject: string | null; body: string | null; template: { subject: string | null; body: string } | null }) {
    const body = (c.body?.trim() || c.template?.body || '').trim();
    const subject = (c.subject?.trim() || c.template?.subject || '').trim();
    if (!body) throw badRequest('CONTENT_REQUIRED', 'Write a message or choose a template before sending');
    if (c.channel === 'EMAIL' && !subject) throw badRequest('SUBJECT_REQUIRED', 'An e-mail campaign needs a subject');
    if (c.channel === 'SMS' && body.length > 1600) throw badRequest('BODY_TOO_LONG', 'SMS messages are limited to 1600 characters');
    return { subject: c.channel === 'EMAIL' ? subject : null, body };
  }

  /** Send now, or schedule for a future time. Re-triggering a campaign that already started is rejected (409), never re-sent. */
  async send(ctx: AuthContext, id: string, scheduledAt?: Date) {
    const c = await this.load(ctx, id);
    if (!['DRAFT', 'SCHEDULED'].includes(c.status)) throw conflict('CAMPAIGN_NOT_SENDABLE', `This campaign is already ${c.status.toLowerCase()} and cannot be sent again`);
    if (c.channel === 'SMS' && !this.delivery.smsAvailable()) throw unprocessable('SMS_NOT_CONFIGURED', SMS_NOT_CONFIGURED);
    this.content(c);
    const now = Date.now();
    if (scheduledAt && scheduledAt.getTime() > now + 60_000) {
      const res = await this.prisma.tenant(ctx.orgId).campaign.updateMany({ where: { id, status: { in: ['DRAFT', 'SCHEDULED'] } }, data: { status: 'SCHEDULED', scheduledAt } });
      if (!res.count) throw conflict('CAMPAIGN_NOT_SENDABLE', 'This campaign was already sent or changed');
      return this.get(ctx, id);
    }
    if (scheduledAt && scheduledAt.getTime() < now - 5 * 60_000) throw badRequest('SCHEDULE_IN_PAST', 'The scheduled time is in the past');
    await this.start(ctx.orgId, id);
    return this.get(ctx, id);
  }

  /**
   * Atomically claims a DRAFT/SCHEDULED campaign (status -> SENDING; the WHERE makes concurrent triggers
   * mutually exclusive), freezes the content, creates the recipient rows once, then delivers.
   */
  private async start(orgId: string, id: string) {
    const db = this.prisma.tenant(orgId);
    const c = await db.campaign.findUnique({ where: { id }, include: { template: { select: { subject: true, body: true } } } });
    if (!c) throw notFound('Campaign');
    const content = this.content(c);
    const claim = await db.campaign.updateMany({ where: { id, status: { in: ['DRAFT', 'SCHEDULED'] } }, data: { status: 'SENDING', subject: content.subject, body: content.body, sentAt: null } });
    if (!claim.count) throw conflict('CAMPAIGN_NOT_SENDABLE', 'This campaign was already sent or is being sent');
    let created = 0;
    try {
      const filter = audienceSchema.parse(c.audienceFilter ?? {});
      const { recipients } = await this.audience.resolve(orgId, c.channel, filter);
      if (!recipients.length) throw unprocessable('NO_RECIPIENTS', 'No eligible recipients: everyone in this segment is opted out, lacks an address or is suppressed');
      await this.prisma.$transaction(
        async (tx) => {
          if (!(await tx.campaignRecipient.count({ where: { campaignId: id } }))) {
            for (let i = 0; i < recipients.length; i += 1000) {
              await tx.campaignRecipient.createMany({
                data: recipients.slice(i, i + 1000).map((r) => ({ campaignId: id, contactId: r.kind === 'contact' ? r.id : null, leadId: r.kind === 'lead' ? r.id : null, email: c.channel === 'EMAIL' ? r.address : null, phone: c.channel === 'SMS' ? r.address : null })),
              });
            }
          }
          created = await tx.campaignRecipient.count({ where: { campaignId: id } });
          await tx.campaign.update({ where: { id }, data: { totalRecipients: created, sentCount: 0, failedCount: 0, unsubscribedCount: 0 } });
        },
        { timeout: 60_000 },
      );
    } catch (e) {
      await db.campaign.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'DRAFT', scheduledAt: null } });
      throw e;
    }
    if (created <= INLINE_LIMIT) {
      await this.dispatch(orgId, id);
      await this.sync(orgId, id);
    } else {
      void this.dispatch(orgId, id)
        .then(() => this.sync(orgId, id))
        .catch((e: Error) => this.logger.error(`campaign ${id} delivery failed: ${e.message}`));
    }
  }

  /**
   * Queues the e-mail for every PENDING recipient that has no EmailLog yet. Safe to call any number of times and from several
   * processes: each batch runs under a per-campaign advisory lock and skips recipients that already have a log, and the BullMQ
   * job id is derived from the recipient, so a recipient is never mailed twice for one campaign.
   */
  async dispatch(orgId: string, campaignId: string) {
    const c = await this.prisma.tenant(orgId).campaign.findUnique({ where: { id: campaignId } });
    if (!c || c.status !== 'SENDING') return { queued: 0 };
    if (c.channel === 'SMS') throw unprocessable('SMS_NOT_CONFIGURED', SMS_NOT_CONFIGURED);
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } });
    const body = c.body ?? '';
    const subject = c.subject ?? '';
    const hasUnsubVar = /\{\{\s*unsubscribe_url\s*\}\}/.test(body);
    this.inflight.add(campaignId);
    let queued = 0;
    try {
      let cursor: string | undefined;
      for (;;) {
        const jobs: { recipientId: string; logId: string; out: OutboundEmail }[] = [];
        let more = true;
        await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`campaign-dispatch:${campaignId}`}))::text AS locked`;
            const pending = await tx.campaignRecipient.findMany({
              where: { campaignId, status: 'PENDING', ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: 'asc' },
              take: BATCH,
              include: { contact: { include: { company: { select: { name: true } } } }, lead: true },
            });
            more = pending.length === BATCH;
            if (!pending.length) return;
            cursor = pending[pending.length - 1]!.id;
            const logged = new Set((await tx.emailLog.findMany({ where: { organizationId: orgId, entityType: 'CampaignRecipient', entityId: { in: pending.map((p) => p.id) } }, select: { entityId: true } })).map((l) => l.entityId));
            for (const p of pending) {
              if (logged.has(p.id)) continue;
              const subjectId = p.contactId ?? p.leadId;
              const skip = !subjectId || !p.email ? 'No e-mail address' : p.contact && (p.contact.marketingOptOut || p.contact.deletedAt) ? 'Skipped: the contact opted out or was deleted after the campaign was started' : null;
              if (skip || !subjectId || !p.email) {
                await tx.campaignRecipient.update({ where: { id: p.id }, data: { status: 'FAILED', error: skip ?? 'No e-mail address' } });
                continue;
              }
              const contact = p.contact ? contactVars(p.contact) : contactVars({ name: p.lead?.name ?? '', email: p.lead?.email, phone: p.lead?.phone, type: 'PERSON', company: p.lead?.company ? { name: p.lead.company } : null });
              const url = this.unsub.url(subjectId, campaignId);
              const vars = { contact, org: { name: org?.name ?? '' }, unsubscribe_url: url };
              const out: OutboundEmail = {
                organizationId: orgId,
                to: p.email,
                subject: oneLine(renderText(subject, vars)) || oneLine(c.name),
                text: renderText(body, vars) + (hasUnsubVar ? '' : `\n\n--\nTo stop receiving these e-mails, open: ${url}`),
                html: renderHtml(body, vars) + (hasUnsubVar ? '' : `<br><br>--<br>To stop receiving these e-mails, <a href="${escapeHtml(url)}">unsubscribe</a>.`),
                templateKey: `campaign:${campaignId}`,
                entityType: 'CampaignRecipient',
                entityId: p.id,
              };
              const log = await this.delivery.createLog(out, tx);
              jobs.push({ recipientId: p.id, logId: log.id, out });
            }
          },
          { timeout: 60_000 },
        );
        for (const j of jobs) {
          const ok = await this.delivery.queue(j.logId, j.out, `campaign-rcpt-${j.recipientId}`);
          if (ok) queued++;
          else {
            await this.prisma.$transaction([
              this.prisma.emailLog.update({ where: { id: j.logId }, data: { status: 'FAILED', error: 'Could not queue the message' } }),
              this.prisma.campaignRecipient.update({ where: { id: j.recipientId }, data: { status: 'FAILED', error: 'Could not queue the message' } }),
            ]);
          }
        }
        if (!more) break;
      }
    } finally {
      this.inflight.delete(campaignId);
    }
    return { queued };
  }

  /**
   * Reconciles per-recipient status with what the mail worker recorded in EmailLog (SENT / FAILED), recomputes the campaign
   * counters from the recipient rows and completes the campaign once nothing is waiting.
   */
  async sync(orgId: string, campaignId: string) {
    const db = this.prisma.tenant(orgId);
    const logs = await db.emailLog.findMany({ where: { templateKey: `campaign:${campaignId}`, entityType: 'CampaignRecipient', status: { in: ['SENT', 'FAILED'] } }, select: { entityId: true, status: true, sentAt: true, error: true }, take: 50_000 });
    if (logs.length) {
      const open = new Map((await this.prisma.campaignRecipient.findMany({ where: { campaignId, status: { in: ['PENDING', 'FAILED'] } }, select: { id: true, status: true } })).map((r) => [r.id, r.status]));
      const writes: Prisma.PrismaPromise<unknown>[] = [];
      for (const l of logs) {
        const cur = l.entityId ? open.get(l.entityId) : undefined;
        if (!cur || !l.entityId) continue;
        if (l.status === 'SENT') writes.push(this.prisma.campaignRecipient.update({ where: { id: l.entityId }, data: { status: 'SENT', sentAt: l.sentAt ?? new Date(), error: null } }));
        else if (cur === 'PENDING') writes.push(this.prisma.campaignRecipient.update({ where: { id: l.entityId }, data: { status: 'FAILED', error: (l.error ?? 'Delivery failed').slice(0, 500) } }));
      }
      for (let i = 0; i < writes.length; i += 100) await this.prisma.$transaction(writes.slice(i, i + 100));
    }
    const s = await this.stats(campaignId);
    await db.campaign.updateMany({ where: { id: campaignId }, data: { totalRecipients: s.total, sentCount: s.sent, failedCount: s.failed, unsubscribedCount: s.unsubscribed } });
    if (s.total > 0 && s.queued === 0) {
      await db.campaign.updateMany({ where: { id: campaignId, status: 'SENDING' }, data: { status: 'SENT', sentAt: new Date() } });
    }
    return s;
  }
}
