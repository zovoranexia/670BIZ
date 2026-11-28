import { z } from 'zod';
import { ADDON_UNIT_LABELS, SUPPORTED_ADDON_KINDS } from '@670biz/shared';
import { pageQuery } from '../common/pagination.js';

const trimmed = (max: number) => z.string().trim().max(max);
const email = z.string().trim().toLowerCase().email().max(160);
const country = z.string().trim().length(2).transform((s) => s.toUpperCase());
const locale = z.enum(['en', 'pt', 'tet', 'id']);
const interval = z.enum(['MONTHLY', 'ANNUAL']);
const planModel = z.enum(['PERPETUAL_LICENSE', 'MANAGED_HYBRID']);
const addonQuantities = z.record(z.string().min(1).max(60), z.coerce.number().int().min(0).max(999));
const money = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/, 'Use a non-negative amount with up to 4 decimals'));
const pct = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) <= 100, 'Max 100'));
const slug = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,58}$/, 'Use lowercase letters, digits and dashes');
/** Dates arrive as strings. A bare `z.coerce.date()` would turn `null`, `0` or `true` into 1970-01-01 instead of rejecting them. */
const isoDate = z.string().trim().min(1).pipe(z.coerce.date());

export const idParams = z.object({ id: z.string().min(1).max(40) });
export const licenseActivationParams = z.object({ id: z.string().min(1).max(40), activationId: z.string().min(1).max(40) });
export const releaseArtifactParams = z.object({ id: z.string().min(1).max(40), artifactId: z.string().min(1).max(40) });
export const downloadParams = z.object({ releaseId: z.string().min(1).max(40), artifactId: z.string().min(1).max(40) });

// ------------------------------------------------------------------ public

/** NOTE: client-supplied totals are intentionally NOT part of the schema: they are stripped and recomputed server-side. */
export const quoteRequestBody = z.object({
  planKey: z.string().trim().min(1).max(60).optional(),
  interval: interval.optional(),
  companyName: trimmed(160).min(2),
  contactName: trimmed(120).min(2),
  email,
  phone: trimmed(40).optional(),
  country: country.optional(),
  industry: trimmed(80).optional(),
  employeeCount: z.coerce.number().int().min(0).max(1_000_000).optional(),
  userCount: z.coerce.number().int().min(0).max(100_000).optional(),
  selectedModules: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
  addons: addonQuantities.optional(),
  needsDataMigration: z.boolean().optional(),
  needsGatewayIntegration: z.boolean().optional(),
  needsTraining: z.boolean().optional(),
  locale: locale.optional(),
  message: trimmed(3000).optional(),
  utm: z.record(z.string().max(60), z.string().max(200)).optional(),
});

export const checkoutBody = z.object({
  companyName: trimmed(160).min(2),
  contactName: trimmed(120).min(2),
  email,
  phone: trimmed(40).optional(),
  country,
  taxId: trimmed(60).optional(),
  domain: trimmed(253).optional(),
  planKey: z.string().trim().min(1).max(60),
  interval: interval.optional(),
  userCount: z.coerce.number().int().min(0).max(100_000).optional(),
  addons: addonQuantities.optional(),
  /** UI hint only (which method the buyer expects to use on the pay page). */
  paymentMethod: z.enum(['BANK_TRANSFER', 'STRIPE', 'PAYPAL', 'LOCAL_QR', 'E_WALLET', 'CASH']).optional(),
  locale: locale.optional(),
  notes: trimmed(2000).optional(),
});

export const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,80}$/, 'Idempotency-Key must be 8-80 URL-safe characters');

export const licenseCheckBody = z.object({
  key: z.string().trim().min(8).max(64),
  domain: z.string().trim().min(1).max(400),
  installationId: z.string().trim().min(1).max(120).optional(),
  version: z.string().trim().max(40).optional(),
});

// ------------------------------------------------------------------ client hub

export const hubLicenseQuery = pageQuery.extend({ status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'REVOKED']).optional() });
export const activationBody = z.object({ domain: z.string().trim().min(1).max(400), environment: z.enum(['PRODUCTION', 'STAGING', 'DEVELOPMENT']).optional() });
export const hubReleaseQuery = z.object({ licenseId: z.string().min(1).max(40).optional() });
export const hubTicketBody = z.object({
  subject: trimmed(200).min(3),
  message: trimmed(10_000).min(3),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  departmentId: z.string().min(1).max(40).optional(),
  licenseId: z.string().min(1).max(40).optional(),
  hostingSubscriptionId: z.string().min(1).max(40).optional(),
});
export const hubInvoiceQuery = pageQuery.extend({ status: z.enum(['SENT', 'VIEWED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID']).optional() });
export const hubTicketQuery = pageQuery.extend({ status: z.enum(['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED']).optional() });

// ------------------------------------------------------------------ admin

export const quoteQuery = pageQuery.extend({
  status: z.enum(['NEW', 'CONTACTED', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM']).optional(),
  assignedToId: z.string().optional(),
});
export const quotePatch = z.object({
  status: z.enum(['NEW', 'CONTACTED', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM']).optional(),
  assignedToId: z.string().min(1).max(40).nullable().optional(),
});

export const orderQuery = pageQuery.extend({
  status: z.enum(['PENDING_PAYMENT', 'PAID', 'PROVISIONING', 'ACTIVE', 'CANCELLED', 'REFUNDED', 'FAILED']).optional(),
  kind: z.enum(['NEW', 'RENEWAL', 'UPGRADE', 'ADDON']).optional(),
  contactId: z.string().optional(),
});
export const issueLicenseBody = z.object({ force: z.boolean().optional(), reason: trimmed(300).optional() });

export const licenseQuery = pageQuery.extend({
  status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'REVOKED']).optional(),
  contactId: z.string().optional(),
});
export const licensePatch = z.object({
  maxInstallations: z.number().int().min(1).max(1000).optional(),
  maxUsers: z.number().int().min(1).nullable().optional(),
  whiteLabel: z.boolean().optional(),
  updatesUntil: isoDate.optional(),
  supportUntil: isoDate.optional(),
  notes: trimmed(2000).nullable().optional(),
});
export const reasonBody = z.object({ reason: trimmed(300).min(3) });
export const optionalReasonBody = z.object({ reason: trimmed(300).optional() });

const semver = z.string().trim().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, 'Use semantic versioning, e.g. 1.4.0');
export const releaseBody = z.object({
  version: semver,
  channel: z.enum(['STABLE', 'BETA']).optional(),
  title: trimmed(200).optional(),
  releaseNotes: trimmed(50_000).optional(),
  requirements: z.record(z.string().max(60), z.string().max(120)).optional(),
});
export const releasePatch = releaseBody.omit({ version: true });
export const releaseQuery = pageQuery.extend({ published: z.enum(['true', 'false']).optional() });

const safeStorageKey = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((k) => !k.includes('\0') && !k.includes('..') && !k.includes('\\') && !k.startsWith('/') && !/^[a-zA-Z]:/.test(k), 'storageKey must be a relative path without ".." segments');
export const artifactBody = z.object({
  kind: z.enum(['SOURCE_ARCHIVE', 'DOCKER_BUNDLE', 'MIGRATION_SCRIPTS', 'DOCUMENTATION']),
  filename: z.string().trim().min(1).max(200).regex(/^[^\r\n"\\/]+$/, 'Invalid filename'),
  storageKey: safeStorageKey,
  sizeBytes: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().trim().toLowerCase().regex(/^[a-f0-9]{64}$/, 'sha256 must be 64 hex characters'),
});

export const hostingQuery = pageQuery.extend({
  status: z.enum(['PROVISIONING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED']).optional(),
  contactId: z.string().optional(),
});
export const hostingPatch = z.object({
  status: z.enum(['PROVISIONING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED']).optional(),
  slaTier: trimmed(40).optional(),
  customDomain: trimmed(253).nullable().optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
});
const instanceFields = {
  name: trimmed(120).min(1),
  domain: trimmed(253).nullable().optional(),
  ipAddress: trimmed(64).nullable().optional(),
  region: trimmed(60).nullable().optional(),
  provider: trimmed(60).nullable().optional(),
  status: z.enum(['PROVISIONING', 'ONLINE', 'DEGRADED', 'OFFLINE', 'MAINTENANCE', 'DECOMMISSIONED']).optional(),
  appVersion: trimmed(40).nullable().optional(),
  lastHealthCheckAt: isoDate.nullable().optional(),
  uptimePercent30d: pct.nullable().optional(),
  sslExpiresAt: isoDate.nullable().optional(),
  diskUsagePercent: pct.nullable().optional(),
  cpuPercent: pct.nullable().optional(),
  memoryPercent: pct.nullable().optional(),
  metrics: z.record(z.string(), z.unknown()).nullable().optional(),
  notes: trimmed(2000).nullable().optional(),
};
export const instanceBody = z.object(instanceFields);
export const instancePatch = z.object(instanceFields).partial();
export const backupBody = z.object({
  status: z.enum(['SUCCESS', 'FAILED']),
  takenAt: isoDate.optional(),
  sizeBytes: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  storageKey: safeStorageKey.optional(),
  retentionUntil: isoDate.optional(),
  error: trimmed(500).optional(),
});

// pricing admin
/** A price the estimator can bill: a positive whole number of cents (at most 2 decimals), below ten million. */
const priceMoney = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,7}(\.\d{1,2})?$/, 'Use a positive amount with at most 2 decimals, e.g. 99.00'))
  .refine((v) => Number(v) > 0, 'The price must be greater than zero');
const planFields = {
  name: trimmed(120).min(2),
  tagline: trimmed(200).nullable().optional(),
  description: trimmed(2000).nullable().optional(),
  features: z.array(trimmed(200)).max(50).optional(),
  translations: z.record(z.string().max(8), z.record(z.string().max(40), z.unknown())).optional(),
  includesSourceCode: z.boolean().optional(),
  whiteLabel: z.boolean().optional(),
  maxInstallations: z.number().int().min(1).max(1000).nullable().optional(),
  maxUsers: z.number().int().min(1).nullable().optional(),
  /** Managed plans: users covered by the base hosting fee (extra users are billed in blocks). Required to sell a managed plan. */
  includedUsers: z.number().int().min(1).max(100_000).nullable().optional(),
  includedUpdateMonths: z.number().int().min(0).max(120).optional(),
  supportLevel: trimmed(30).nullable().optional(),
  isFeatured: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
};
export const planBody = z.object({ key: slug, model: planModel, ...planFields });
export const planPatch = z.object(planFields).partial();

export const priceBody = z.object({
  kind: z.enum(['LICENSE_ONE_TIME', 'SETUP_FEE', 'HOSTING_MONTHLY', 'HOSTING_ANNUAL', 'SUPPORT_RENEWAL_ANNUAL']),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  amount: priceMoney,
  isActive: z.boolean().optional(),
});
export const pricePatch = z.object({ amount: priceMoney.optional(), isActive: z.boolean().optional() });
export const priceParams = z.object({ priceId: z.string().min(1).max(40) });

const addonFields = {
  name: trimmed(120).min(2),
  description: trimmed(1000).nullable().optional(),
  kind: z.enum(SUPPORTED_ADDON_KINDS).optional(),
  appliesTo: planModel.nullable().optional(),
  currencyCode: z.literal('USD').optional(),
  amount: priceMoney,
  /** How the add-on is counted; the estimator only understands these. */
  unit: z.enum(ADDON_UNIT_LABELS).nullable().optional(),
  translations: z.record(z.string().max(8), z.record(z.string().max(40), z.unknown())).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
};
export const addonBody = z.object({ key: slug, ...addonFields });
export const addonPatch = z.object(addonFields).partial();
