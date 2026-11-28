import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';
import { loginSchema } from '../auth/auth.schemas.js';

export const slugParams = z.object({ slug: z.string().trim().min(2).max(80) });
export const portalLoginBody = loginSchema.pick({ email: true, password: true });

export const profilePatch = z.object({ name: z.string().trim().min(2).max(120).optional(), locale: z.enum(['en', 'pt', 'tet', 'id']).optional() });

export const portalInvoiceQuery = pageQuery.extend({ status: z.enum(['SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID']).optional(), open: z.enum(['true', 'false']).optional() });
export const portalQuoteQuery = pageQuery.extend({ status: z.enum(['SENT', 'VIEWED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CONVERTED']).optional() });

const today = () => new Date().toISOString().slice(0, 10);
export const statementQuery = z.object({
  contactId: z.string().min(1).max(40).optional(),
  from: dateString.optional(),
  to: dateString.default(() => today()),
});

export const portalTicketQuery = pageQuery.extend({ status: z.enum(['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED']).optional() });
export const portalTicketBody = z.object({
  subject: z.string().trim().min(3).max(200),
  message: z.string().trim().min(3).max(10_000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  contactId: z.string().min(1).max(40).optional(),
});
export const portalReplyBody = z.object({ message: z.string().trim().min(1).max(10_000) });
