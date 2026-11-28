import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { moduleOfPermission, type PermissionKey } from '@670biz/shared';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { D } from '../common/money.js';
import { paged, skipTake, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebhookDispatcher } from '../webhooks/dispatcher.service.js';
import type { ContactCreate, ContactUpdate } from './crm.schemas.js';
import { CustomFieldsService } from './custom-fields.service.js';

export type ContactScope = 'contact' | 'supplier';
type Action = 'read' | 'create' | 'update' | 'delete';
interface Kind {
  isCustomer: boolean;
  isSupplier: boolean;
}

/** Permission + module check usable inside services (the guard only sees the route's declared keys). */
export function can(ctx: AuthContext, key: PermissionKey): boolean {
  const mod = moduleOfPermission(key);
  return ctx.permissions.has(key) && (mod === 'CORE' || ctx.modules.has(mod));
}

const OPEN_TICKET = ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD'] as const;
const OPEN_BALANCE = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'] as const;
const supplierOnly = (k: Kind) => k.isSupplier && !k.isCustomer;

export interface ContactFilters {
  q?: string;
  isCustomer?: boolean;
  isSupplier?: boolean;
  status?: string;
  groupId?: string;
  tag?: string;
  ownerId?: string;
  type?: 'PERSON' | 'COMPANY';
  marketingOptOut?: boolean;
}

/** The WHERE shared by the list and the CSV export (same visibility rules: supplier-only rows need supplier:read). */
export function contactListWhere(ctx: AuthContext, q: ContactFilters, scope: ContactScope): Prisma.ContactWhereInput {
  const and: Prisma.ContactWhereInput[] = [{ deletedAt: null }];
  if (scope === 'supplier') and.push({ isSupplier: true });
  if (scope === 'contact' && !can(ctx, 'supplier:read')) and.push({ NOT: { isSupplier: true, isCustomer: false } });
  if (q.isCustomer !== undefined) and.push({ isCustomer: q.isCustomer });
  if (q.isSupplier !== undefined) and.push({ isSupplier: q.isSupplier });
  if (q.status) and.push({ status: q.status as never });
  if (q.groupId) and.push({ customerGroupId: q.groupId });
  if (q.tag) and.push({ tags: { has: q.tag } });
  if (q.ownerId) and.push({ ownerId: q.ownerId });
  if (q.type) and.push({ type: q.type });
  if (q.marketingOptOut !== undefined) and.push({ marketingOptOut: q.marketingOptOut });
  if (q.q) {
    const contains = { contains: q.q, mode: 'insensitive' as const };
    and.push({ OR: [{ name: contains }, { email: contains }, { code: contains }, { phone: contains }, { mobile: contains }] });
  }
  return { AND: and };
}

@Injectable()
export class ContactsService {
  private readonly logger = new Logger('Contacts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly customFields: CustomFieldsService,
    private readonly webhooks: WebhookDispatcher,
  ) {}

  /**
   * Suppliers share the Contact table but have their own permission family:
   * a supplier-ONLY contact needs `supplier:<action>`; every other contact needs `contact:<action>`.
   * (Routes also declare their own key, so a mixed customer+supplier contact is checked on both.)
   */
  private assertKind(ctx: AuthContext, action: Action, kind: Kind) {
    const key = (supplierOnly(kind) ? `supplier:${action}` : `contact:${action}`) as PermissionKey;
    if (!can(ctx, key)) throw forbidden('MISSING_PERMISSION', `Missing permission: ${key}`);
  }

  private async load(ctx: AuthContext, id: string, scope: ContactScope) {
    const c = await this.prisma.tenant(ctx.orgId).contact.findFirst({ where: { id, deletedAt: null, ...(scope === 'supplier' ? { isSupplier: true } : {}) } });
    if (!c) throw notFound(scope === 'supplier' ? 'Supplier' : 'Contact');
    return c;
  }

  /** Used by other CRM services: loads a contact and applies the supplier/contact permission rule. */
  async assertAccessible(ctx: AuthContext, id: string, action: Action) {
    const c = await this.load(ctx, id, 'contact');
    this.assertKind(ctx, action, c);
    return c;
  }

  // ------------------------------------------------------------------ list / get
  async list(ctx: AuthContext, q: PageQuery & ContactFilters, scope: ContactScope) {
    const db = this.prisma.tenant(ctx.orgId);
    const where = contactListWhere(ctx, q, scope);
    const [items, total] = await Promise.all([
      db.contact.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], include: { customerGroup: { select: { id: true, name: true } } }, ...skipTake(q) }),
      db.contact.count({ where }),
    ]);
    return paged(items, total, q);
  }

  /** 360° profile. Related sections are only included when the caller may read them. */
  async profile(ctx: AuthContext, id: string, scope: ContactScope) {
    const db = this.prisma.tenant(ctx.orgId);
    const base = await this.load(ctx, id, scope);
    this.assertKind(ctx, 'read', base);

    const canInvoices = can(ctx, 'invoice:read');
    const canTickets = can(ctx, 'ticket:read');
    const canInteractions = can(ctx, 'interaction:read');

    const [contact, interactions, invoices, tickets, balance, byCurrency] = await Promise.all([
      db.contact.findFirstOrThrow({
        where: { id },
        include: {
          addresses: { orderBy: [{ isDefault: 'desc' }, { type: 'asc' }] },
          customerGroup: true,
          company: { select: { id: true, name: true, email: true, phone: true } },
          people: { where: { deletedAt: null }, select: { id: true, name: true, jobTitle: true, email: true, phone: true, mobile: true }, orderBy: { name: 'asc' } },
        },
      }),
      canInteractions ? db.interaction.findMany({ where: { contactId: id }, orderBy: { occurredAt: 'desc' }, take: 20 }) : null,
      canInvoices
        ? db.invoice.findMany({ where: { contactId: id }, orderBy: [{ issueDate: 'desc' }, { number: 'desc' }], take: 10, select: { id: true, number: true, status: true, issueDate: true, dueDate: true, currencyCode: true, total: true, balanceDue: true } })
        : null,
      canTickets
        ? db.ticket.findMany({ where: { contactId: id, status: { in: [...OPEN_TICKET] } }, orderBy: { lastActivityAt: 'desc' }, take: 10, select: { id: true, number: true, subject: true, status: true, priority: true, lastActivityAt: true } })
        : null,
      canInvoices ? db.invoice.aggregate({ where: { contactId: id, status: { in: [...OPEN_BALANCE] } }, _sum: { balanceDue: true } }) : null,
      canInvoices ? db.invoice.groupBy({ by: ['currencyCode'], where: { contactId: id, status: { in: [...OPEN_BALANCE] } }, _sum: { balanceDue: true } }) : null,
    ]);

    return {
      contact,
      interactions,
      invoices,
      openTickets: tickets,
      /** Sum of Invoice.balanceDue over the contact's issued, unsettled invoices (null if the caller may not read invoices). */
      balance: balance ? D(balance._sum.balanceDue ?? 0).toFixed(4) : null,
      balanceByCurrency: byCurrency ? Object.fromEntries(byCurrency.map((r) => [r.currencyCode, D(r._sum.balanceDue ?? 0).toFixed(4)])) : null,
    };
  }

  // ------------------------------------------------------------------ write
  private async checkRefs(ctx: AuthContext, b: { companyId?: string | null; customerGroupId?: string | null; ownerId?: string | null; currencyCode?: string | null }, selfId?: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (b.companyId) {
      if (b.companyId === selfId) throw badRequest('INVALID_COMPANY', 'A contact cannot be its own parent company');
      const company = await db.contact.findFirst({ where: { id: b.companyId, deletedAt: null }, select: { type: true } });
      if (!company) throw badRequest('INVALID_COMPANY', 'Parent company not found');
      if (company.type !== 'COMPANY') throw badRequest('INVALID_COMPANY', 'Parent must be a company');
    }
    if (b.customerGroupId && !(await db.customerGroup.findFirst({ where: { id: b.customerGroupId }, select: { id: true } }))) throw badRequest('INVALID_GROUP', 'Customer group not found');
    if (b.ownerId && !(await db.membership.findFirst({ where: { userId: b.ownerId, status: 'ACTIVE' }, select: { id: true } }))) throw badRequest('INVALID_OWNER', 'Owner must be an active member of this organization');
    if (b.currencyCode && !(await this.prisma.currency.findUnique({ where: { code: b.currencyCode }, select: { code: true } }))) throw badRequest('INVALID_CURRENCY', 'Unknown currency');
  }

  async create(ctx: AuthContext, b: ContactCreate, scope: ContactScope) {
    if (scope === 'supplier' && !b.isSupplier) throw badRequest('NOT_A_SUPPLIER', 'Suppliers must have isSupplier=true');
    this.assertKind(ctx, 'create', b);
    await this.checkRefs(ctx, b);
    const customFields = await this.customFields.validate(ctx.orgId, 'CONTACT', b.customFields);
    const created = await this.prisma.tenant(ctx.orgId).contact.create({
      data: { ...this.data(b), customFields: customFields as Prisma.InputJsonValue, createdById: ctx.userId } as never,
      include: { customerGroup: { select: { id: true, name: true } } },
    });
    this.webhooks.emit(ctx.orgId, 'contact.created', { contactId: created.id, name: created.name, email: created.email, isCustomer: created.isCustomer, isSupplier: created.isSupplier }, `contact.created:${created.id}`).catch((e: Error) => this.logger.warn(`webhook emit failed: ${e.message}`));
    return created;
  }

  async update(ctx: AuthContext, id: string, b: ContactUpdate, scope: ContactScope) {
    const db = this.prisma.tenant(ctx.orgId);
    const current = await this.load(ctx, id, scope);
    this.assertKind(ctx, 'update', current);
    const next = { isCustomer: b.isCustomer ?? current.isCustomer, isSupplier: b.isSupplier ?? current.isSupplier };
    if (!next.isCustomer && !next.isSupplier) throw badRequest('INVALID_KIND', 'A contact must be a customer, a supplier or both');
    if (scope === 'supplier' && !next.isSupplier) throw badRequest('NOT_A_SUPPLIER', 'Use the contacts endpoint to convert a supplier into a customer-only contact');
    this.assertKind(ctx, 'update', next);
    await this.checkRefs(ctx, b, id);

    const data: Record<string, unknown> = this.data(b);
    if (b.customFields !== undefined) data.customFields = (await this.customFields.validate(ctx.orgId, 'CONTACT', b.customFields, current.customFields)) as Prisma.InputJsonValue;
    return db.contact.update({ where: { id }, data: data as never, include: { customerGroup: { select: { id: true, name: true } } } });
  }

  /** Soft delete. The contact's portal logins are removed so a CLIENT user loses access immediately. */
  async remove(ctx: AuthContext, id: string, scope: ContactScope) {
    const c = await this.load(ctx, id, scope);
    this.assertKind(ctx, 'delete', c);
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      await tx.contact.update({ where: { id }, data: { deletedAt: new Date() } });
      await tx.portalAccess.deleteMany({ where: { contactId: id } });
    });
  }

  /** Strips undefined/meta keys and converts money / nullables to what Prisma expects. */
  private data(b: Partial<ContactCreate> & Partial<ContactUpdate>): Record<string, unknown> {
    const { customFields: _cf, ...rest } = b as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) out[k] = v;
    return out;
  }

  // ------------------------------------------------------------------ addresses
  async addresses(ctx: AuthContext, contactId: string) {
    await this.assertAccessible(ctx, contactId, 'read');
    return this.prisma.contactAddress.findMany({ where: { contactId }, orderBy: [{ isDefault: 'desc' }, { type: 'asc' }, { id: 'asc' }] });
  }

  async addAddress(ctx: AuthContext, contactId: string, b: { type: string; isDefault: boolean; [k: string]: unknown }) {
    await this.assertAccessible(ctx, contactId, 'update');
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      if (b.isDefault) await tx.contactAddress.updateMany({ where: { contactId, type: b.type as never }, data: { isDefault: false } });
      return tx.contactAddress.create({ data: { ...b, contactId } as never });
    });
  }

  async updateAddress(ctx: AuthContext, contactId: string, addressId: string, b: Record<string, unknown>) {
    await this.assertAccessible(ctx, contactId, 'update');
    return this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const addr = await tx.contactAddress.findFirst({ where: { id: addressId, contactId } });
      if (!addr) throw notFound('Address');
      if (b.isDefault) await tx.contactAddress.updateMany({ where: { contactId, type: (b.type ?? addr.type) as never, id: { not: addressId } }, data: { isDefault: false } });
      return tx.contactAddress.update({ where: { id: addressId }, data: b as never });
    });
  }

  async removeAddress(ctx: AuthContext, contactId: string, addressId: string) {
    await this.assertAccessible(ctx, contactId, 'update');
    const res = await this.prisma.contactAddress.deleteMany({ where: { id: addressId, contactId } });
    if (!res.count) throw notFound('Address');
  }

  // ------------------------------------------------------------------ customer groups
  groups(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).customerGroup.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { contacts: { where: { deletedAt: null } } } } } });
  }

  createGroup(ctx: AuthContext, b: { name: string; description?: string | null; discountPercent: string }) {
    return this.prisma.tenant(ctx.orgId).customerGroup.create({ data: b as never });
  }

  async updateGroup(ctx: AuthContext, id: string, b: { name?: string; description?: string | null; discountPercent?: string }) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.customerGroup.findUnique({ where: { id } }))) throw notFound('Customer group');
    return db.customerGroup.update({ where: { id }, data: b as never });
  }

  async removeGroup(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.customerGroup.findUnique({ where: { id } }))) throw notFound('Customer group');
    if (await db.contact.count({ where: { customerGroupId: id, deletedAt: null } })) throw conflict('GROUP_IN_USE', 'Move or remove the contacts in this group first');
    // Soft-deleted contacts may still reference it: detach them.
    await db.$transaction([db.contact.updateMany({ where: { customerGroupId: id }, data: { customerGroupId: null } }), db.customerGroup.delete({ where: { id } })]);
  }
}
