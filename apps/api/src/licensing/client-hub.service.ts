import { createReadStream } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { ENV, type Env } from '../config/env.js';
import { InvoicesService } from '../invoicing/invoices.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import { LicensesService } from './licenses.service.js';
import type { activationBody, hubInvoiceQuery, hubLicenseQuery, hubTicketBody, hubTicketQuery } from './licensing.schemas.js';
import { normalizeDomain, plain } from './licensing.util.js';
import { ReleasesService } from './releases.service.js';

const OPEN_INVOICE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as const;
const DAY = 86_400_000;

/**
 * Customer self-service. EVERY query below is constrained to `ctx.contactIds` (the
 * contacts linked to the logged-in CLIENT user through PortalAccess); an id that
 * belongs to somebody else is indistinguishable from one that does not exist (404).
 */
@Injectable()
export class ClientHubService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly licenses: LicensesService,
    private readonly releases: ReleasesService,
    private readonly invoices: InvoicesService,
    private readonly numbering: NumberingService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  /** The caller's contact ids. Non-customer accounts (staff with client_hub permissions) have no scope and are refused. */
  private scope(ctx: AuthContext): string[] {
    if (!ctx.contactIds) throw forbidden('CLIENT_ONLY', 'The client hub is only available to customer accounts');
    return [...ctx.contactIds];
  }

  private decorate<T extends { updatesUntil: Date; supportUntil: Date; maxInstallations: number }>(l: T, now = new Date()) {
    return { ...l, updatesActive: l.updatesUntil > now, supportActive: l.supportUntil > now };
  }

  // ------------------------------------------------------------------ overview

  async overview(ctx: AuthContext) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const now = new Date();
    const soon = new Date(now.getTime() + 60 * DAY);
    const [contacts, licenses, activeActivations, hosting, hostingIssues, openTickets, unpaid, latest] = await Promise.all([
      db.contact.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      db.license.findMany({ where: { contactId: { in: ids } }, select: { status: true, updatesUntil: true } }),
      db.licenseActivation.count({ where: { status: 'ACTIVE', license: { contactId: { in: ids }, organizationId: ctx.orgId } } }),
      db.hostingSubscription.count({ where: { contactId: { in: ids } } }),
      db.hostedInstance.count({ where: { status: { in: ['DEGRADED', 'OFFLINE'] }, subscription: { contactId: { in: ids } } } }),
      db.ticket.count({ where: { contactId: { in: ids }, status: { notIn: ['RESOLVED', 'CLOSED'] } } }),
      db.invoice.aggregate({ where: { contactId: { in: ids }, status: { in: [...OPEN_INVOICE] } }, _sum: { balanceDue: true }, _count: true }),
      db.release.findFirst({ where: { isPublished: true, publishedAt: { not: null } }, orderBy: { publishedAt: 'desc' }, select: { version: true, publishedAt: true } }),
    ]);
    return {
      contacts,
      licenses: {
        total: licenses.length,
        active: licenses.filter((l) => l.status === 'ACTIVE').length,
        updatesExpiringSoon: licenses.filter((l) => l.status === 'ACTIVE' && l.updatesUntil > now && l.updatesUntil <= soon).length,
        updatesExpired: licenses.filter((l) => l.status === 'ACTIVE' && l.updatesUntil <= now).length,
      },
      activations: { active: activeActivations },
      hosting: { total: hosting, needingAttention: hostingIssues },
      tickets: { open: openTickets },
      invoices: { unpaidCount: unpaid._count, unpaidAmount: D(unpaid._sum.balanceDue ?? 0).toFixed(2) },
      latestRelease: latest,
    };
  }

  // ------------------------------------------------------------------ licenses

  async listLicenses(ctx: AuthContext, q: z.infer<typeof hubLicenseQuery>) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.LicenseWhereInput = {
      contactId: { in: ids },
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ key: { contains: q.q, mode: 'insensitive' } }, { plan: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.license.findMany({
        where, orderBy: { createdAt: 'desc' }, ...skipTake(q as PageQuery),
        select: {
          id: true, key: true, status: true, issuedAt: true, updatesUntil: true, supportUntil: true, maxInstallations: true, maxUsers: true, whiteLabel: true, lastCheckInAt: true,
          plan: { select: { key: true, name: true, model: true, includesSourceCode: true } },
          activations: { where: { status: 'ACTIVE' }, select: { id: true, domain: true, environment: true, appVersion: true, activatedAt: true, lastCheckInAt: true }, orderBy: { activatedAt: 'asc' } },
        },
      }),
      db.license.count({ where }),
    ]);
    return paged(items.map((l) => ({ ...this.decorate(l), activeInstallations: l.activations.filter((a) => a.environment === 'PRODUCTION').length })), total, q as PageQuery);
  }

  private async ownLicense(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const lic = await this.prisma.tenant(ctx.orgId).license.findFirst({ where: { id, contactId: { in: ids } } });
    if (!lic) throw notFound('License');
    return lic;
  }

  async getLicense(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const lic = await this.prisma.tenant(ctx.orgId).license.findFirst({
      where: { id, contactId: { in: ids } },
      include: {
        plan: { select: { key: true, name: true, model: true, includesSourceCode: true, supportLevel: true } }, originOrder: { select: { number: true } },
        activations: { orderBy: [{ status: 'asc' }, { activatedAt: 'desc' }], select: { id: true, domain: true, environment: true, status: true, appVersion: true, activatedAt: true, lastCheckInAt: true, deactivatedAt: true } },
      },
    });
    if (!lic) throw notFound('License');
    const { originOrder, ...rest } = lic;
    return { ...this.decorate(rest), orderNumber: originOrder.number, activeInstallations: lic.activations.filter((a) => a.status === 'ACTIVE' && a.environment === 'PRODUCTION').length };
  }

  async activate(ctx: AuthContext, licenseId: string, b: z.infer<typeof activationBody>) {
    const lic = await this.ownLicense(ctx, licenseId);
    if (lic.status !== 'ACTIVE') throw conflict('LICENSE_NOT_ACTIVE', 'Only active licenses can bind domains');
    const domain = normalizeDomain(b.domain);
    if (!domain) throw badRequest('INVALID_DOMAIN', 'Enter a valid domain name, e.g. erp.company.com');
    const r = await this.licenses.bindDomain(ctx.orgId, lic.id, domain, { environment: b.environment ?? 'PRODUCTION' });
    if (!r.ok) {
      if (r.reason === 'NOT_ACTIVE') throw conflict('LICENSE_NOT_ACTIVE', 'Only active licenses can bind domains');
      throw conflict('ACTIVATION_LIMIT_REACHED', r.reason === 'LIMIT' ? `This license allows ${lic.maxInstallations} production installation(s). Deactivate a domain first.` : 'Too many staging/development domains are active. Deactivate one first.');
    }
    if (r.alreadyActive) throw conflict('DOMAIN_ALREADY_ACTIVE', 'This domain is already activated for the license');
    return plain(r.activation);
  }

  async deactivate(ctx: AuthContext, licenseId: string, activationId: string) {
    const lic = await this.ownLicense(ctx, licenseId);
    return plain(await this.licenses.deactivate(this.prisma.tenant(ctx.orgId), lic.id, activationId));
  }

  // ------------------------------------------------------------------ releases

  /** Eligible licenses (ACTIVE, owned by the caller), optionally narrowed to one. */
  private async entitlementLicenses(ctx: AuthContext, licenseId?: string) {
    const ids = this.scope(ctx);
    const licenses = await this.prisma.tenant(ctx.orgId).license.findMany({ where: { contactId: { in: ids }, ...(licenseId ? { id: licenseId } : {}) }, select: { id: true, status: true, updatesUntil: true } });
    if (licenseId && !licenses.length) throw notFound('License');
    return licenses;
  }

  async listReleases(ctx: AuthContext, licenseId?: string) {
    const licenses = await this.entitlementLicenses(ctx, licenseId);
    const eligible = licenses.filter((l) => l.status === 'ACTIVE');
    const horizon = eligible.reduce<Date | null>((best, l) => (!best || l.updatesUntil > best ? l.updatesUntil : best), null);
    const releases = await this.prisma.tenant(ctx.orgId).release.findMany({ where: { isPublished: true, publishedAt: { not: null } }, orderBy: { publishedAt: 'desc' }, include: { artifacts: { orderBy: { filename: 'asc' } } } });
    return plain({
      updatesUntil: horizon,
      items: releases.map((r) => ({
        id: r.id, version: r.version, channel: r.channel, title: r.title, releaseNotes: r.releaseNotes, requirements: r.requirements, publishedAt: r.publishedAt,
        downloadable: !!horizon && !!r.publishedAt && r.publishedAt <= horizon,
        artifacts: r.artifacts.map((a) => ({ id: a.id, kind: a.kind, filename: a.filename, sizeBytes: a.sizeBytes, sha256: a.sha256 })),
      })),
    });
  }

  /** Entitlement check -> file resolution -> audit row + counter -> stream. */
  async prepareDownload(ctx: AuthContext, releaseId: string, artifactId: string, licenseId: string | undefined, client: { ip?: string; userAgent?: string }) {
    const licenses = await this.entitlementLicenses(ctx, licenseId);
    const db = this.prisma.tenant(ctx.orgId);
    const release = await db.release.findFirst({ where: { id: releaseId, isPublished: true, publishedAt: { not: null } } });
    if (!release?.publishedAt) throw notFound('Release');
    const artifact = await db.releaseArtifact.findFirst({ where: { id: artifactId, releaseId } });
    if (!artifact) throw notFound('Artifact');

    const eligible = licenses.filter((l) => l.status === 'ACTIVE');
    if (!eligible.length) throw forbidden('NO_ACTIVE_LICENSE', 'An active license is required to download releases');
    const entitled = eligible.filter((l) => release.publishedAt! <= l.updatesUntil).sort((a, b) => b.updatesUntil.getTime() - a.updatesUntil.getTime())[0];
    if (!entitled) throw forbidden('UPDATES_EXPIRED', 'This release was published after your updates period ended. Renew updates and support to download it.');

    const file = await this.releases.resolveFile(artifact.storageKey);
    await db.$transaction(async (tx) => {
      await tx.releaseDownload.create({ data: { licenseId: entitled.id, releaseId, artifactId, userId: ctx.userId, ipAddress: client.ip, userAgent: client.userAgent?.slice(0, 300) } });
      await tx.releaseArtifact.update({ where: { id: artifact.id }, data: { downloadCount: { increment: 1 } } });
    });
    return { stream: createReadStream(file.path), size: file.size, filename: artifact.filename, sha256: artifact.sha256 };
  }

  // ------------------------------------------------------------------ hosting

  async hosting(ctx: AuthContext) {
    const ids = this.scope(ctx);
    const subs = await this.prisma.tenant(ctx.orgId).hostingSubscription.findMany({
      where: { contactId: { in: ids } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, number: true, status: true, billingInterval: true, amount: true, currencyCode: true, currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true, slaTier: true, customDomain: true,
        plan: { select: { key: true, name: true } },
        instance: {
          select: {
            id: true, name: true, domain: true, region: true, status: true, appVersion: true, lastHealthCheckAt: true, uptimePercent30d: true, lastBackupAt: true, sslExpiresAt: true, diskUsagePercent: true, cpuPercent: true, memoryPercent: true,
            backups: { orderBy: { takenAt: 'desc' }, take: 5, select: { id: true, status: true, takenAt: true, sizeBytes: true, retentionUntil: true } },
          },
        },
      },
    });
    return plain({ items: subs });
  }

  // ------------------------------------------------------------------ invoices

  listInvoices(ctx: AuthContext, q: z.infer<typeof hubInvoiceQuery>) {
    this.scope(ctx);
    return this.invoices.list(ctx, q as PageQuery & { status?: string });
  }

  async getInvoice(ctx: AuthContext, id: string) {
    const ids = this.scope(ctx);
    const own = await this.prisma.tenant(ctx.orgId).invoice.findFirst({ where: { id, contactId: { in: ids }, status: { not: 'DRAFT' } }, select: { id: true } });
    if (!own) throw notFound('Invoice');
    return this.invoices.get(ctx, id);
  }

  // ------------------------------------------------------------------ tickets

  async listTickets(ctx: AuthContext, q: z.infer<typeof hubTicketQuery>) {
    const ids = this.scope(ctx);
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.TicketWhereInput = {
      contactId: { in: ids },
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { subject: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.ticket.findMany({ where, orderBy: { lastActivityAt: 'desc' }, ...skipTake(q as PageQuery), select: { id: true, number: true, subject: true, status: true, priority: true, licenseId: true, hostingSubscriptionId: true, createdAt: true, lastActivityAt: true } }),
      db.ticket.count({ where }),
    ]);
    return paged(items, total, q as PageQuery);
  }

  async createTicket(ctx: AuthContext, b: z.infer<typeof hubTicketBody>) {
    const ids = this.scope(ctx);
    if (!ids.length) throw forbidden('NO_CUSTOMER_PROFILE', 'This account is not linked to a customer profile');
    const db = this.prisma.tenant(ctx.orgId);

    // Linked records must belong to the caller; anything else is "not found".
    let contactId = ids[0]!;
    if (b.licenseId) {
      const lic = await db.license.findFirst({ where: { id: b.licenseId, contactId: { in: ids } }, select: { contactId: true } });
      if (!lic) throw notFound('License');
      contactId = lic.contactId;
    }
    if (b.hostingSubscriptionId) {
      const sub = await db.hostingSubscription.findFirst({ where: { id: b.hostingSubscriptionId, contactId: { in: ids } }, select: { contactId: true } });
      if (!sub) throw notFound('Hosting subscription');
      if (!b.licenseId) contactId = sub.contactId;
    }
    if (b.departmentId && !(await db.supportDepartment.findFirst({ where: { id: b.departmentId, isActive: true, isPublic: true }, select: { id: true } }))) throw notFound('Department');

    const user = ctx.userId ? await this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } }) : null;
    const ticket = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'TICKET');
      return tx.ticket.create({
        data: {
          number, subject: b.subject, status: 'OPEN', priority: b.priority ?? 'MEDIUM', source: 'PORTAL', departmentId: b.departmentId, contactId, requesterName: user?.name, requesterEmail: user?.email,
          licenseId: b.licenseId, hostingSubscriptionId: b.hostingSubscriptionId,
          messages: { create: { authorType: 'CONTACT', authorContactId: contactId, isInternal: false, body: b.message, channel: 'PORTAL' } },
        } as never,
        select: { id: true, number: true, subject: true, status: true, priority: true, licenseId: true, hostingSubscriptionId: true, createdAt: true },
      });
    });
    await this.webhooks.emit(ctx.orgId, 'ticket.created', { ticketId: ticket.id, number: ticket.number, contactId, licenseId: b.licenseId ?? null, hostingSubscriptionId: b.hostingSubscriptionId ?? null }, `ticket.created:${ticket.id}`);
    return ticket;
  }
}
