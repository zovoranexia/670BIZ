import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { issueLicenseBody, orderQuery, quotePatch, quoteQuery } from './licensing.schemas.js';
import { parseMeta, plain } from './licensing.util.js';
import { ProvisioningService } from './provisioning.service.js';

/** Staff views of B2B quote requests and license/hosting orders. */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: ProvisioningService,
  ) {}

  // ------------------------------------------------------------------ quote requests

  async listQuotes(ctx: AuthContext, q: z.infer<typeof quoteQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.B2BQuoteRequestWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { companyName: { contains: q.q, mode: 'insensitive' } }, { contactName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.b2BQuoteRequest.findMany({ where, orderBy: { createdAt: 'desc' }, include: { plan: { select: { key: true, name: true } } }, ...skipTake(q as PageQuery) }),
      db.b2BQuoteRequest.count({ where }),
    ]);
    return plain(paged(items, total, q as PageQuery));
  }

  async getQuote(ctx: AuthContext, id: string) {
    const r = await this.prisma.tenant(ctx.orgId).b2BQuoteRequest.findUnique({ where: { id }, include: { plan: { select: { key: true, name: true, model: true } }, contact: { select: { id: true, name: true, email: true } } } });
    if (!r) throw notFound('Quote request');
    return plain(r);
  }

  async updateQuote(ctx: AuthContext, id: string, b: z.infer<typeof quotePatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.b2BQuoteRequest.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Quote request');
    if (b.assignedToId) {
      const member = await db.membership.findFirst({ where: { userId: b.assignedToId, status: 'ACTIVE' }, select: { id: true } });
      if (!member) throw badRequest('ASSIGNEE_NOT_FOUND', 'The assignee is not an active member of this organization');
    }
    return plain(await db.b2BQuoteRequest.update({ where: { id }, data: { ...(b.status ? { status: b.status } : {}), ...(b.assignedToId !== undefined ? { assignedToId: b.assignedToId } : {}) } }));
  }

  // ------------------------------------------------------------------ orders

  async listOrders(ctx: AuthContext, q: z.infer<typeof orderQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.LicenseOrderWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.contactId ? { contactId: q.contactId } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { contact: { name: { contains: q.q, mode: 'insensitive' } } }, { contact: { email: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      db.licenseOrder.findMany({
        where, orderBy: { createdAt: 'desc' }, ...skipTake(q as PageQuery),
        include: { contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true } }, invoice: { select: { id: true, number: true, status: true, total: true } } },
      }),
      db.licenseOrder.count({ where }),
    ]);
    return plain(paged(items.map(({ customerNotes, ...o }) => ({ ...o, checkout: parseMeta(customerNotes) })), total, q as PageQuery));
  }

  async getOrder(ctx: AuthContext, id: string) {
    const o = await this.prisma.tenant(ctx.orgId).licenseOrder.findUnique({
      where: { id },
      include: {
        contact: { select: { id: true, name: true, email: true } }, plan: { select: { key: true, name: true, model: true } }, items: { include: { addon: { select: { key: true, name: true } } } },
        invoice: { select: { id: true, number: true, status: true, total: true, balanceDue: true } }, project: { select: { id: true, code: true, name: true, status: true } },
        issuedLicenses: { select: { id: true, key: true, status: true, updatesUntil: true } }, hosting: { select: { id: true, number: true, status: true } },
      },
    });
    if (!o) throw notFound('Order');
    const { customerNotes, ...rest } = o;
    return plain({ ...rest, checkout: parseMeta(customerNotes) });
  }

  /**
   * Manually issue the license for an order (or retry a failed automatic provisioning).
   * Without `force` the order's invoice must be paid.
   */
  async issueLicense(ctx: AuthContext, orderId: string, b: z.infer<typeof issueLicenseBody>) {
    const order = await this.prisma.tenant(ctx.orgId).licenseOrder.findUnique({ where: { id: orderId }, select: { id: true, model: true, kind: true } });
    if (!order) throw notFound('Order');
    if (order.model !== 'PERPETUAL_LICENSE' && order.kind === 'NEW') throw conflict('NOT_A_LICENSE_ORDER', 'This is a hosting order; use provision instead');
    const outcome = await this.provisioning.provision(ctx.orgId, orderId, { force: b.force });
    return { ...outcome, order: await this.getOrder(ctx, orderId) };
  }

  /** Re-run provisioning for any paid order (idempotent). */
  async provision(ctx: AuthContext, orderId: string, b: z.infer<typeof issueLicenseBody>) {
    if (!(await this.prisma.tenant(ctx.orgId).licenseOrder.findUnique({ where: { id: orderId }, select: { id: true } }))) throw notFound('Order');
    const outcome = await this.provisioning.provision(ctx.orgId, orderId, { force: b.force });
    return { ...outcome, order: await this.getOrder(ctx, orderId) };
  }
}
