import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

const optStr = (max: number) => z.string().trim().max(max).optional();
const nullableStr = (max: number) => z.string().trim().max(max).nullable().optional();
const amount = z.coerce.string().regex(/^\d+(\.\d{1,4})?$/, 'Use a non-negative amount with up to 4 decimals');
const iso2 = z.string().trim().length(2).transform((s) => s.toUpperCase());
const currency = z.string().trim().length(3).transform((s) => s.toUpperCase());
const id = z.string().min(1).max(40);
export const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');
const customFields = z.record(z.string(), z.unknown());
const interactionType = z.enum(['CALL', 'EMAIL', 'MEETING', 'SMS', 'WHATSAPP', 'VISIT', 'NOTE']);

// ------------------------------------------------------------------ contacts
const contactBase = {
  type: z.enum(['PERSON', 'COMPANY']),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  code: nullableStr(40),
  name: z.string().trim().min(1).max(200),
  firstName: nullableStr(100),
  lastName: nullableStr(100),
  companyId: id.nullable().optional(),
  jobTitle: nullableStr(120),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: nullableStr(40),
  mobile: nullableStr(40),
  website: nullableStr(200),
  taxId: nullableStr(60),
  currencyCode: currency.nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  creditLimit: amount.nullable().optional(),
  customerGroupId: id.nullable().optional(),
  ownerId: id.nullable().optional(),
  source: nullableStr(120),
  status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']),
  preferredLocale: z.enum(['en', 'pt', 'tet', 'id']).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30),
  customFields: customFields.nullable().optional(),
  marketingOptOut: z.boolean(),
};
/** `supplier` flips the defaults: POST /crm/suppliers creates a supplier-only contact unless told otherwise. */
const makeContactCreate = (supplier: boolean) =>
  z
    .object({
      ...contactBase,
      type: contactBase.type.default('COMPANY'),
      isCustomer: contactBase.isCustomer.default(!supplier),
      isSupplier: contactBase.isSupplier.default(supplier),
      status: contactBase.status.default('ACTIVE'),
      tags: contactBase.tags.default([]),
      marketingOptOut: contactBase.marketingOptOut.default(false),
    })
    .refine((c) => c.isCustomer || c.isSupplier, { message: 'A contact must be a customer, a supplier or both', path: ['isCustomer'] });
export const contactCreate = makeContactCreate(false);
export const supplierCreate = makeContactCreate(true);
export const contactUpdate = z.object({
  type: contactBase.type.optional(),
  isCustomer: contactBase.isCustomer.optional(),
  isSupplier: contactBase.isSupplier.optional(),
  code: contactBase.code,
  name: contactBase.name.optional(),
  firstName: contactBase.firstName,
  lastName: contactBase.lastName,
  companyId: contactBase.companyId,
  jobTitle: contactBase.jobTitle,
  email: contactBase.email,
  phone: contactBase.phone,
  mobile: contactBase.mobile,
  website: contactBase.website,
  taxId: contactBase.taxId,
  currencyCode: contactBase.currencyCode,
  paymentTermsDays: contactBase.paymentTermsDays,
  creditLimit: contactBase.creditLimit,
  customerGroupId: contactBase.customerGroupId,
  ownerId: contactBase.ownerId,
  source: contactBase.source,
  status: contactBase.status.optional(),
  preferredLocale: contactBase.preferredLocale,
  tags: contactBase.tags.optional(),
  customFields: contactBase.customFields,
  marketingOptOut: contactBase.marketingOptOut.optional(),
});
export type ContactCreate = z.infer<typeof contactCreate>;
export type ContactUpdate = z.infer<typeof contactUpdate>;

export const contactListQuery = pageQuery.extend({
  isCustomer: boolQuery.optional(),
  isSupplier: boolQuery.optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']).optional(),
  groupId: id.optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  ownerId: id.optional(),
  type: z.enum(['PERSON', 'COMPANY']).optional(),
  marketingOptOut: boolQuery.optional(),
});
/** Same filters as the list, without paging (CSV export). */
export const contactExportQuery = contactListQuery.omit({ page: true, pageSize: true });

const importCell = z.string().trim().max(500).optional();
/** One CSV row, every cell as text exactly as read from the file; the service normalises and validates it. */
export const importRow = z.object({
  type: importCell,
  name: importCell,
  firstName: importCell,
  lastName: importCell,
  company: importCell,
  jobTitle: importCell,
  email: importCell,
  phone: importCell,
  mobile: importCell,
  website: importCell,
  taxId: importCell,
  code: importCell,
  status: importCell,
  group: importCell,
  paymentTermsDays: importCell,
  creditLimit: importCell,
  currencyCode: importCell,
  tags: importCell,
  source: importCell,
  marketingOptOut: importCell,
});
export type ImportRow = z.infer<typeof importRow>;
export const contactImportBody = z.object({ rows: z.array(importRow).min(1).max(200), dryRun: z.boolean().default(true) });

export const addressBody = z.object({
  type: z.enum(['BILLING', 'SHIPPING', 'OTHER']).default('BILLING'),
  isDefault: z.boolean().default(false),
  line1: z.string().trim().min(1).max(200),
  line2: nullableStr(200),
  city: nullableStr(100),
  state: nullableStr(100),
  postalCode: nullableStr(20),
  country: iso2.nullable().optional(),
});
export const addressPatch = z.object({
  type: z.enum(['BILLING', 'SHIPPING', 'OTHER']).optional(),
  isDefault: z.boolean().optional(),
  line1: z.string().trim().min(1).max(200).optional(),
  line2: nullableStr(200),
  city: nullableStr(100),
  state: nullableStr(100),
  postalCode: nullableStr(20),
  country: iso2.nullable().optional(),
});
export const contactAddressParams = z.object({ id, addressId: id });

// ------------------------------------------------------------------ groups / custom fields
export const groupBody = z.object({
  name: z.string().trim().min(1).max(100),
  description: nullableStr(300),
  discountPercent: z.coerce.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) <= 100, 'Max 100').default('0'),
});
// Patch schemas are spelled out (not `.partial()`): Zod 4 still applies inner defaults to absent keys, which would silently reset fields.
export const groupPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: nullableStr(300),
  discountPercent: z.coerce.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) <= 100, 'Max 100').optional(),
});

export const customFieldType = z.enum(['TEXT', 'TEXTAREA', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'BOOLEAN', 'URL', 'EMAIL', 'PHONE']);
export const customFieldBody = z
  .object({
    entityType: z.enum(['CONTACT', 'LEAD']).default('CONTACT'),
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores, starting with a letter'),
    label: z.string().trim().min(1).max(120),
    type: customFieldType,
    options: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
    isRequired: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    isActive: z.boolean().default(true),
    labelTranslations: z.record(z.string(), z.string().max(120)).optional(),
  })
  .refine((d) => !['SELECT', 'MULTI_SELECT'].includes(d.type) || (d.options?.length ?? 0) > 0, { message: 'SELECT fields need options', path: ['options'] });
export const customFieldPatch = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  options: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
  isRequired: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  isActive: z.boolean().optional(),
  labelTranslations: z.record(z.string(), z.string().max(120)).optional(),
});
export const customFieldQuery = z.object({ entityType: z.enum(['CONTACT', 'LEAD']).optional() });

// ------------------------------------------------------------------ leads
export const stageBody = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  probability: z.number().int().min(0).max(100).default(0),
  type: z.enum(['OPEN', 'WON', 'LOST']).default('OPEN'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
});
export const stagePatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  probability: z.number().int().min(0).max(100).optional(),
  type: z.enum(['OPEN', 'WON', 'LOST']).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
});

const leadBase = {
  name: z.string().trim().min(1).max(200),
  company: nullableStr(200),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: nullableStr(40),
  source: nullableStr(120),
  stageId: id.optional(),
  ownerId: id.nullable().optional(),
  score: z.number().int().min(0).max(100).optional(),
  expectedValue: amount.nullable().optional(),
  currencyCode: currency.nullable().optional(),
  expectedCloseDate: dateString.nullable().optional(),
  nextFollowUpAt: z.coerce.date().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  customFields: customFields.nullable().optional(),
};
export const leadCreate = z.object(leadBase);
const { stageId: _stageId, ...leadUpdateBase } = leadBase; // stage changes go through POST /leads/:id/move
export const leadUpdate = z.object({ ...leadUpdateBase, name: leadBase.name.optional() });
export type LeadCreate = z.infer<typeof leadCreate>;
export type LeadUpdate = z.infer<typeof leadUpdate>;

export const leadListQuery = pageQuery.extend({
  stageId: id.optional(),
  ownerId: id.optional(),
  status: z.enum(['OPEN', 'CONVERTED', 'LOST']).optional(),
});
export const moveBody = z.object({ stageId: id });
export const stageReorderBody = z.object({ ids: z.array(id).min(1).max(100) });
export const boardQuery = z.object({
  ownerId: id.optional(),
  q: z.string().trim().max(120).optional(),
  /** Leads returned per stage column; the rest load through the paged list. */
  perStage: z.coerce.number().int().min(1).max(100).default(30),
});
export const lostBody = z.object({ reason: z.string().trim().min(1).max(300) });
export const convertBody = z.object({
  /** Link to this existing contact instead of creating one. */
  contactId: id.optional(),
  type: z.enum(['PERSON', 'COMPANY']).optional(),
  note: z.string().trim().max(1000).optional(),
});

// ------------------------------------------------------------------ interactions
export const interactionBody = z
  .object({
    contactId: id.optional(),
    leadId: id.optional(),
    type: interactionType,
    subject: optStr(200),
    body: z.string().trim().max(10_000).optional(),
    occurredAt: z.coerce.date().optional(),
    durationMinutes: z.number().int().min(0).max(24 * 60).optional(),
    outcome: optStr(200),
    followUpAt: z.coerce.date().optional(),
  })
  .refine((i) => i.contactId || i.leadId, { message: 'contactId or leadId is required', path: ['contactId'] });
export const interactionQuery = pageQuery.extend({ contactId: id.optional(), leadId: id.optional(), type: interactionType.optional() });
