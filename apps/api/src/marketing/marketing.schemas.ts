import { z } from 'zod';
import { pageQuery } from '../common/pagination.js';

const id = z.string().min(1).max(40);
const channel = z.enum(['EMAIL', 'SMS']);
const tag = z.string().trim().min(1).max(40);

// ------------------------------------------------------------------ templates
const templateBody = (c: 'EMAIL' | 'SMS') => (c === 'SMS' ? 1600 : 20_000);

const templateBase = {
  name: z.string().trim().min(1).max(120),
  channel,
  locale: z.enum(['en', 'pt', 'tet', 'id']),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().trim().min(1).max(20_000),
  isActive: z.boolean(),
};

export const templateCreate = z
  .object({ ...templateBase, channel: templateBase.channel.default('EMAIL'), locale: templateBase.locale.default('en'), isActive: templateBase.isActive.default(true) })
  .superRefine((t, c) => {
    if (t.channel === 'EMAIL' && !t.subject?.trim()) c.addIssue({ code: 'custom', path: ['subject'], message: 'An e-mail template needs a subject' });
    if (t.body.length > templateBody(t.channel)) c.addIssue({ code: 'custom', path: ['body'], message: `SMS templates are limited to ${templateBody('SMS')} characters` });
  });

// Patch schemas are spelled out (not `.partial()`): Zod 4 re-applies inner defaults to absent keys.
export const templatePatch = z.object({
  name: templateBase.name.optional(),
  locale: templateBase.locale.optional(),
  subject: templateBase.subject,
  body: templateBase.body.optional(),
  isActive: templateBase.isActive.optional(),
});

export const templateListQuery = pageQuery.extend({
  channel: channel.optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

export const previewBody = z.object({
  channel: channel.default('EMAIL'),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().max(20_000),
  /** Render with a real contact's data instead of the sample values. */
  contactId: id.optional(),
});

export const testSendBody = z.object({
  channel: channel.default('EMAIL'),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().trim().min(1).max(20_000),
});

// ------------------------------------------------------------------ campaigns
export const audienceSchema = z.object({
  scope: z.enum(['CUSTOMERS', 'LEADS']).default('CUSTOMERS'),
  /** Customers only: member of ANY of these customer groups. Empty/absent = every group. */
  customerGroupIds: z.array(id).max(50).optional(),
  /** Customers and leads: carries ANY of these tags. */
  tags: z.array(tag).max(30).optional(),
  /** Customers only. Defaults to ACTIVE customers. */
  statuses: z.array(z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED'])).max(3).optional(),
  /** Leads only: in ANY of these stages (open stages only are ever mailed). */
  leadStageIds: z.array(id).max(50).optional(),
});
export type AudienceFilter = z.infer<typeof audienceSchema>;

const campaignBase = {
  name: z.string().trim().min(1).max(150),
  channel,
  templateId: id.nullable().optional(),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().trim().max(20_000).nullable().optional(),
  audience: audienceSchema,
};

export const campaignCreate = z.object({ ...campaignBase, channel: campaignBase.channel.default('EMAIL') });
export const campaignPatch = z.object({
  name: campaignBase.name.optional(),
  templateId: campaignBase.templateId,
  subject: campaignBase.subject,
  body: campaignBase.body,
  audience: audienceSchema.optional(),
});

export const campaignListQuery = pageQuery.extend({
  status: z.enum(['DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'PAUSED', 'CANCELLED']).optional(),
  channel: channel.optional(),
});

export const audiencePreviewBody = z.object({ channel: channel.default('EMAIL'), audience: audienceSchema });

export const sendBody = z.object({
  /** Omit to send immediately; a future instant schedules the send. */
  scheduledAt: z.coerce.date().optional(),
});

export const recipientListQuery = pageQuery.extend({
  status: z.enum(['PENDING', 'SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'FAILED', 'UNSUBSCRIBED']).optional(),
});

// ------------------------------------------------------------------ public unsubscribe
export const unsubscribeQuery = z.object({ token: z.string().min(10).max(400) });
