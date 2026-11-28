import { z } from 'zod';
import { pageQuery } from '../common/pagination.js';

const id = z.string().min(1).max(40);
const trimmed = (max: number) => z.string().trim().max(max);
const nullableId = id.nullable().optional();
const status = z.enum(['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED']);
const priority = z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
const source = z.enum(['WEB', 'PORTAL', 'EMAIL', 'PHONE', 'API', 'INTERNAL']);
const locale = z.enum(['en', 'pt', 'tet', 'id']);
const emailAddr = z.string().trim().toLowerCase().email().max(200);
const tags = z.array(z.string().trim().min(1).max(40)).max(20);
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

export const idParams = z.object({ id });
export const slugParams = z.object({ orgSlug: z.string().trim().min(1).max(80), slug: z.string().trim().min(1).max(120) });
export const orgSlugParams = z.object({ orgSlug: z.string().trim().min(1).max(80) });

// ------------------------------------------------------------------ tickets

const SORT_KEYS = ['number', 'subject', 'priority', 'status', 'createdAt', 'lastActivityAt', 'resolutionDueAt'] as const;

export const ticketListQuery = pageQuery.extend({
  /** A concrete status, or `active` (everything not yet resolved). */
  status: z.union([status, z.literal('active')]).optional(),
  priority: priority.optional(),
  departmentId: id.optional(),
  /** `mine`, `unassigned` or a user id. */
  assignee: z.union([z.enum(['mine', 'unassigned']), id]).optional(),
  sla: z.enum(['breached', 'atRisk']).optional(),
  contactId: id.optional(),
  source: source.optional(),
  sort: z.string().regex(new RegExp(`^(${SORT_KEYS.join('|')}):(asc|desc)$`)).optional(),
});

export const ticketCreate = z
  .object({
    subject: trimmed(200).min(3),
    /** The customer's description, logged as the first message of the thread. */
    message: trimmed(20_000).min(1).optional(),
    contactId: id.optional(),
    requesterName: trimmed(160).optional(),
    requesterEmail: emailAddr.optional(),
    priority: priority.default('MEDIUM'),
    source: source.default('INTERNAL'),
    departmentId: id.optional(),
    assigneeId: id.optional(),
    /** Assign to the least busy member of the department when no assignee is given. */
    autoAssign: z.boolean().default(false),
    tags: tags.default([]),
    relatedInvoiceId: id.optional(),
    relatedSalesOrderId: id.optional(),
    projectId: id.optional(),
    licenseId: id.optional(),
    hostingSubscriptionId: id.optional(),
  })
  .refine((v) => v.contactId || v.requesterEmail, { message: 'Choose a customer or enter the requester e-mail', path: ['contactId'] });

/** No defaults here (Zod 4 `.partial()` re-applies them): defaults live in ticketCreate. */
export const ticketPatch = z.object({
  subject: trimmed(200).min(3).optional(),
  status: status.optional(),
  priority: priority.optional(),
  departmentId: nullableId,
  contactId: nullableId,
  requesterName: trimmed(160).nullable().optional(),
  requesterEmail: emailAddr.nullable().optional(),
  tags: tags.optional(),
  relatedInvoiceId: nullableId,
  relatedSalesOrderId: nullableId,
  projectId: nullableId,
  licenseId: nullableId,
  hostingSubscriptionId: nullableId,
});

export const ticketAssign = z.object({ assigneeId: id.nullable() });

export const ticketMessageBody = z.object({
  body: trimmed(20_000).min(1),
  isInternal: z.boolean().default(false),
  /** Optionally move the ticket in the same step (needs ticket:update). */
  status: status.optional(),
});

export const hubReplyBody = z.object({ body: trimmed(10_000).min(1) });
export const hubRatingBody = z.object({ rating: z.number().int().min(1).max(5) });

// ------------------------------------------------------------------ departments / SLA / canned replies

export const departmentBody = z.object({
  name: trimmed(80).min(2),
  email: emailAddr.nullable().optional(),
  isPublic: z.boolean().default(true),
  isActive: z.boolean().default(true),
  memberIds: z.array(id).max(200).default([]),
});
export const departmentPatch = z.object({
  name: trimmed(80).min(2).optional(),
  email: emailAddr.nullable().optional(),
  isPublic: z.boolean().optional(),
  isActive: z.boolean().optional(),
  memberIds: z.array(id).max(200).optional(),
});
export const departmentQuery = pageQuery.extend({ active: boolQuery.optional() });

const minutes = z.number().int().min(1).max(525_600);
export const slaBody = z
  .object({
    name: trimmed(80).min(2),
    priority,
    firstResponseMinutes: minutes,
    resolutionMinutes: minutes,
    businessHoursOnly: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.resolutionMinutes >= v.firstResponseMinutes, { message: 'Resolution target must not be shorter than the first-response target', path: ['resolutionMinutes'] });
export const slaPatch = z.object({
  name: trimmed(80).min(2).optional(),
  priority: priority.optional(),
  firstResponseMinutes: minutes.optional(),
  resolutionMinutes: minutes.optional(),
  businessHoursOnly: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const shortcut = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^\/?[a-z0-9][a-z0-9_-]{0,29}$/, 'Use letters, digits, dash or underscore (max 30)')
  .transform((s) => (s.startsWith('/') ? s : `/${s}`));
export const cannedBody = z.object({
  title: trimmed(120).min(2),
  shortcut: shortcut.nullable().optional(),
  body: trimmed(10_000).min(1),
  departmentId: nullableId,
  isShared: z.boolean().default(true),
});
export const cannedPatch = z.object({
  title: trimmed(120).min(2).optional(),
  shortcut: shortcut.nullable().optional(),
  body: trimmed(10_000).min(1).optional(),
  departmentId: nullableId,
  isShared: z.boolean().optional(),
});
export const cannedQuery = pageQuery.extend({ departmentId: id.optional() });
export const cannedRender = z
  .object({ id: id.optional(), body: trimmed(10_000).min(1).optional(), ticketId: id.optional() })
  .refine((v) => v.id || v.body, { message: 'Send a canned reply id or a body', path: ['id'] });

// ------------------------------------------------------------------ knowledge base

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single dashes')
  .max(100);
const kbVisibility = z.enum(['PUBLIC', 'INTERNAL']);
const kbStatus = z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']);

export const kbCategoryBody = z.object({
  name: trimmed(100).min(2),
  slug: slug.optional(),
  parentId: id.nullable().optional(),
  description: trimmed(500).nullable().optional(),
  visibility: kbVisibility.default('PUBLIC'),
});
export const kbCategoryPatch = z.object({
  name: trimmed(100).min(2).optional(),
  slug: slug.optional(),
  parentId: id.nullable().optional(),
  description: trimmed(500).nullable().optional(),
  visibility: kbVisibility.optional(),
});
export const kbReorder = z.object({ ids: z.array(id).min(1).max(500) });

export const kbArticleQuery = pageQuery.extend({
  categoryId: id.optional(),
  status: kbStatus.optional(),
  visibility: kbVisibility.optional(),
  locale: locale.optional(),
  sort: z.string().regex(/^(title|updatedAt|publishedAt|viewCount):(asc|desc)$/).optional(),
});
export const kbArticleBody = z.object({
  title: trimmed(200).min(3),
  slug: slug.optional(),
  excerpt: trimmed(400).nullable().optional(),
  body: z.string().max(100_000).default(''),
  categoryId: id.nullable().optional(),
  locale: locale.default('en'),
  visibility: kbVisibility.default('PUBLIC'),
  status: kbStatus.default('DRAFT'),
  tags: tags.default([]),
  /** Create this article as a translation of an existing one (shares its translation group). */
  translationOfId: id.optional(),
});
export const kbArticlePatch = z.object({
  title: trimmed(200).min(3).optional(),
  slug: slug.optional(),
  excerpt: trimmed(400).nullable().optional(),
  body: z.string().max(100_000).optional(),
  categoryId: id.nullable().optional(),
  locale: locale.optional(),
  visibility: kbVisibility.optional(),
  status: kbStatus.optional(),
  tags: tags.optional(),
});
export const kbFeedback = z.object({ helpful: z.boolean() });

export const publicKbQuery = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(120).optional(),
  locale: locale.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export const publicKbArticleQuery = z.object({ locale: locale.optional() });

export type TicketCreate = z.infer<typeof ticketCreate>;
export type TicketPatch = z.infer<typeof ticketPatch>;
export type TicketListQuery = z.infer<typeof ticketListQuery>;
export type KbArticleBody = z.infer<typeof kbArticleBody>;
export type KbArticlePatch = z.infer<typeof kbArticlePatch>;
