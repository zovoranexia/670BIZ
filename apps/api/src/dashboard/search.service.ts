import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { allowed } from './dashboard.service.js';

export interface SearchHit {
  kind: string;
  id: string;
  title: string;
  subtitle: string | null;
  /** Backoffice path. Convention: every resource's detail page lives at <list path>/<id>. */
  href: string;
}

const LIMIT = 5;

/**
 * Global record search for the command palette. Every resource is searched only when the caller
 * holds its read permission (module enabled), and always through the tenant-scoped client, so
 * results can never cross organizations or exceed the caller's rights. Client-portal users get nothing.
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(ctx: AuthContext, rawQuery: string): Promise<SearchHit[]> {
    const q = rawQuery.trim();
    if (q.length < 2 || ctx.contactIds) return [];
    const db = this.prisma.tenant(ctx.orgId);
    const has = (s: string) => ({ contains: s, mode: 'insensitive' as const });
    const tasks: Promise<SearchHit[]>[] = [];

    if (allowed(ctx, 'contact:read')) {
      tasks.push(
        db.contact
          .findMany({ where: { deletedAt: null, OR: [{ name: has(q) }, { email: has(q) }, { code: has(q) }, { phone: has(q) }] }, orderBy: { name: 'asc' }, take: LIMIT, select: { id: true, name: true, email: true, isSupplier: true } })
          .then((rows) => rows.map((r) => ({ kind: r.isSupplier ? 'supplier' : 'contact', id: r.id, title: r.name, subtitle: r.email, href: `/app/crm/contacts/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'invoice:read')) {
      tasks.push(
        db.invoice
          .findMany({ where: { OR: [{ number: has(q) }, { reference: has(q) }, { contact: { name: has(q) } }] }, orderBy: { createdAt: 'desc' }, take: LIMIT, select: { id: true, number: true, status: true, contact: { select: { name: true } } } })
          .then((rows) => rows.map((r) => ({ kind: 'invoice', id: r.id, title: r.number, subtitle: `${r.contact.name} - ${r.status}`, href: `/app/sales/invoices/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'product:read')) {
      tasks.push(
        db.product
          .findMany({ where: { deletedAt: null, OR: [{ name: has(q) }, { sku: has(q) }, { barcode: has(q) }] }, orderBy: { name: 'asc' }, take: LIMIT, select: { id: true, name: true, sku: true } })
          .then((rows) => rows.map((r) => ({ kind: 'product', id: r.id, title: r.name, subtitle: r.sku, href: `/app/inventory/products/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'lead:read')) {
      tasks.push(
        db.lead
          .findMany({ where: { OR: [{ name: has(q) }, { company: has(q) }, { email: has(q) }] }, orderBy: { createdAt: 'desc' }, take: LIMIT, select: { id: true, name: true, company: true } })
          .then((rows) => rows.map((r) => ({ kind: 'lead', id: r.id, title: r.name, subtitle: r.company, href: `/app/crm/leads/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'ticket:read')) {
      tasks.push(
        db.ticket
          .findMany({ where: { OR: [{ number: has(q) }, { subject: has(q) }, { requesterEmail: has(q) }] }, orderBy: { lastActivityAt: 'desc' }, take: LIMIT, select: { id: true, number: true, subject: true } })
          .then((rows) => rows.map((r) => ({ kind: 'ticket', id: r.id, title: `${r.number} ${r.subject}`, subtitle: null, href: `/app/support/tickets/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'project:read')) {
      tasks.push(
        db.project
          .findMany({ where: { OR: [{ name: has(q) }, { code: has(q) }] }, orderBy: { createdAt: 'desc' }, take: LIMIT, select: { id: true, name: true, code: true } })
          .then((rows) => rows.map((r) => ({ kind: 'project', id: r.id, title: r.name, subtitle: r.code, href: `/app/work/projects/${r.id}` }))),
      );
    }
    if (allowed(ctx, 'employee:read')) {
      tasks.push(
        db.employee
          .findMany({ where: { deletedAt: null, OR: [{ firstName: has(q) }, { lastName: has(q) }, { employeeNo: has(q) }, { email: has(q) }] }, orderBy: { lastName: 'asc' }, take: LIMIT, select: { id: true, firstName: true, lastName: true, employeeNo: true } })
          .then((rows) => rows.map((r) => ({ kind: 'employee', id: r.id, title: `${r.firstName} ${r.lastName}`, subtitle: r.employeeNo, href: `/app/hr/employees/${r.id}` }))),
      );
    }

    return (await Promise.all(tasks)).flat();
  }
}
