import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';
import { WEBHOOK_EVENTS } from '../webhooks/events.js';

const nullableStr = (max: number) => z.string().trim().max(max).nullable().optional();
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB colour').transform((s) => s.toUpperCase());
const id = z.string().min(1).max(40);

// ------------------------------------------------------------------ organization
export const orgPatch = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  legalName: nullableStr(200),
  taxId: nullableStr(60),
  registrationNumber: nullableStr(60),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: nullableStr(40),
  // http(s) only: the value is rendered as a link (portal, PDFs, e-mails); z.url() alone accepts javascript: and data:.
  website: z.string().trim().max(200).refine((u) => /^https?:\/\//i.test(u) && URL.canParse(u), 'Use an http(s) URL').nullable().optional(),
  addressLine1: nullableStr(200),
  addressLine2: nullableStr(200),
  city: nullableStr(100),
  state: nullableStr(100),
  postalCode: nullableStr(20),
  country: z.string().trim().length(2).transform((s) => s.toUpperCase()).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  baseCurrencyCode: z.string().trim().length(3).transform((s) => s.toUpperCase()).optional(),
  defaultLocale: z.enum(['en', 'pt', 'tet', 'id']).optional(),
  dateFormat: z.enum(['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd', 'dd.MM.yyyy']).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  defaultPaymentTermsDays: z.number().int().min(0).max(365).optional(),
  invoiceFooter: nullableStr(1000),
  invoiceTerms: nullableStr(5000),
  logoUrl: z.string().trim().max(500).refine((u) => /^https?:\/\//i.test(u) && URL.canParse(u), 'Use an http(s) URL').nullable().optional(),
  brandPrimaryHex: hex.nullable().optional(),
  brandAccentHex: hex.nullable().optional(),
  portalEnabled: z.boolean().optional(),
});
export type OrgPatch = z.infer<typeof orgPatch>;

export const moduleParams = z.object({ module: z.enum(['CORE', 'ACCOUNTING', 'SALES', 'POS', 'INVENTORY', 'PURCHASES', 'CRM', 'MARKETING', 'WORK', 'SUPPORT', 'KNOWLEDGE_BASE', 'HRM', 'PAYROLL', 'LICENSING', 'CLIENT_PORTAL']) });
export const moduleBody = z.object({ enabled: z.boolean() });

// ------------------------------------------------------------------ members / roles / keys
export const inviteBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), roleId: id, name: z.string().trim().min(2).max(120).optional() });
export const memberRoleBody = z.object({ roleId: id });
export const memberListQuery = pageQuery.extend({ status: z.enum(['ACTIVE', 'INVITED', 'SUSPENDED']).optional(), roleId: id.optional() });

const permissionKeys = z.array(z.string().min(3).max(80)).max(500);
export const roleCreate = z.object({ name: z.string().trim().min(2).max(60), description: nullableStr(300), permissions: permissionKeys });
export const rolePatch = z.object({ name: z.string().trim().min(2).max(60).optional(), description: nullableStr(300), permissions: permissionKeys.optional() });

export const apiKeyCreate = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: permissionKeys.min(1),
  expiresAt: z.coerce.date().refine((d) => d.getTime() > Date.now(), 'Must be in the future').optional(),
  rateLimitPerMin: z.number().int().min(1).max(100_000).optional(),
});

// ------------------------------------------------------------------ webhooks
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);
export const webhookCreate = z.object({ url: z.string().trim().min(8).max(2000), description: nullableStr(300), events, isActive: z.boolean().default(true) });
export const webhookPatch = z.object({ url: z.string().trim().min(8).max(2000).optional(), description: nullableStr(300), events: events.optional(), isActive: z.boolean().optional() });
export const deliveryQuery = pageQuery.extend({ status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'EXHAUSTED']).optional(), endpointId: id.optional() });
export const deliveryEndpointQuery = pageQuery.extend({ status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'EXHAUSTED']).optional() });

// ------------------------------------------------------------------ logs
const range = { from: dateString.optional(), to: dateString.optional() };
export const activityQuery = pageQuery.extend({ ...range, userId: id.optional(), action: z.string().trim().max(80).optional(), entityType: z.string().trim().max(60).optional(), entityId: z.string().trim().max(60).optional() });
export const emailLogQuery = pageQuery.extend({ ...range, status: z.enum(['QUEUED', 'SENT', 'FAILED', 'BOUNCED']).optional(), templateKey: z.string().trim().max(80).optional() });
export const jobLogQuery = pageQuery.extend({ ...range, queue: z.string().trim().max(40).optional(), status: z.enum(['WAITING', 'ACTIVE', 'COMPLETED', 'FAILED', 'DELAYED']).optional(), jobName: z.string().trim().max(80).optional() });
