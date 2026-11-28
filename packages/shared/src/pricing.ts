/**
 * Commercial catalogue + estimator math, shared by the marketing site (display,
 * estimator) and the API (authoritative quote/order totals).
 *
 * ALL amounts are integer USD cents: no floating point anywhere in money math.
 *
 * SOURCE OF TRUTH: the database (`PricingPlan`/`PricingPrice`/`PricingAddon`), edited in the
 * backoffice under Platform > Pricing. The API builds a `Catalog` from those rows
 * (`buildCatalog`) and prices every order with it; the website builds the same catalog from
 * `GET /api/public/plans`, so what a visitor sees is what the invoice charges.
 * `PLANS` / `ADDONS` below are only the DEFAULT catalog: the sample numbers the seed loads into
 * a fresh database (docs/ARCHITECTURE.md A3) and the fallback of `estimate()` when no catalog
 * is passed (tests, tools). Editing them does not change prices of an existing installation.
 */
import type { AppModuleKey } from './rbac/resources';

export type PlanModel = 'PERPETUAL_LICENSE' | 'MANAGED_HYBRID';
export type BillingInterval = 'MONTHLY' | 'ANNUAL';

export interface PlanDef {
  key: string;
  model: PlanModel;
  featured?: boolean;
  includesSourceCode: boolean;
  /** Perpetual plans: production installations included. */
  maxInstallations?: number;
  /** One-time license price (perpetual). */
  licenseCents?: number;
  /** Optional yearly renewal of updates and support (perpetual). */
  renewalAnnualCents?: number;
  /** One-time setup & implementation fee (hybrid). */
  setupCents?: number;
  hostingMonthlyCents?: number;
  hostingAnnualCents?: number;
  /** Hybrid: users covered by the base hosting fee. */
  includedUsers?: number;
  /** Only for plans that come from the database: the copy the backoffice stores for them. */
  display?: PlanDisplay;
}

/** Names and copy entered in the backoffice (used when the site has no built-in translation for a plan key). */
export interface PlanDisplay {
  name: string;
  tagline?: string | null;
  features?: readonly string[];
  /** Per locale: { pt: { name, tagline, features } } */
  translations?: Record<string, { name?: string; tagline?: string; features?: readonly string[] } | undefined>;
}

export const PLANS: readonly PlanDef[] = [
  {
    key: 'perpetual-standard',
    model: 'PERPETUAL_LICENSE',
    includesSourceCode: true,
    maxInstallations: 1,
    licenseCents: 149_000,
    renewalAnnualCents: 29_900,
  },
  {
    key: 'perpetual-enterprise',
    model: 'PERPETUAL_LICENSE',
    featured: true,
    includesSourceCode: true,
    maxInstallations: 2,
    licenseCents: 299_000,
    renewalAnnualCents: 59_900,
  },
  {
    key: 'managed-business',
    model: 'MANAGED_HYBRID',
    includesSourceCode: false,
    setupCents: 49_000,
    hostingMonthlyCents: 14_900,
    hostingAnnualCents: 149_000,
    includedUsers: 25,
  },
  {
    key: 'managed-enterprise',
    model: 'MANAGED_HYBRID',
    featured: true,
    includesSourceCode: false,
    setupCents: 149_000,
    hostingMonthlyCents: 34_900,
    hostingAnnualCents: 349_000,
    includedUsers: 100,
  },
] as const;

export type AddonUnit = 'flat' | 'perInstallation' | 'perDay' | 'perGateway' | 'perYear';

export interface AddonDef {
  key: string;
  kind: 'ONE_TIME' | 'RECURRING_ANNUAL';
  appliesTo?: PlanModel;
  amountCents: number;
  unit: AddonUnit;
  /** Whether the buyer picks a quantity (days, gateways, installations). */
  quantifiable: boolean;
  /** Only for add-ons that come from the database: the name entered in the backoffice. */
  display?: AddonDisplay;
}

export interface AddonDisplay {
  name: string;
  translations?: Record<string, { name?: string } | undefined>;
}

export const ADDONS: readonly AddonDef[] = [
  { key: 'extra-installation', kind: 'ONE_TIME', appliesTo: 'PERPETUAL_LICENSE', amountCents: 49_000, unit: 'perInstallation', quantifiable: true },
  { key: 'data-migration', kind: 'ONE_TIME', amountCents: 35_000, unit: 'flat', quantifiable: false },
  { key: 'gateway-integration', kind: 'ONE_TIME', amountCents: 49_000, unit: 'perGateway', quantifiable: true },
  { key: 'staff-training', kind: 'ONE_TIME', amountCents: 25_000, unit: 'perDay', quantifiable: true },
  { key: 'brand-customization', kind: 'ONE_TIME', appliesTo: 'MANAGED_HYBRID', amountCents: 30_000, unit: 'flat', quantifiable: false },
  { key: 'priority-support', kind: 'RECURRING_ANNUAL', appliesTo: 'PERPETUAL_LICENSE', amountCents: 30_000, unit: 'perYear', quantifiable: false },
] as const;

export const PRICED_MODULES: readonly AppModuleKey[] = [
  'ACCOUNTING', 'SALES', 'POS', 'INVENTORY', 'PURCHASES', 'CRM', 'MARKETING',
  'WORK', 'SUPPORT', 'KNOWLEDGE_BASE', 'HRM', 'PAYROLL',
];

/** Extra hosting per started block of 25 users above the plan's included users: 20% of base monthly. */
export const USER_BLOCK_SIZE = 25;
export const USER_BLOCK_SURCHARGE_PCT = 20;
/** Annual hosting = 10 x monthly (two months free), mirrored in the plan prices. */
export const ANNUAL_MONTHS_BILLED = 10;

/** Everything a price depends on. Built from the database (API, website) or taken from the defaults. */
export interface Catalog {
  plans: readonly PlanDef[];
  addons: readonly AddonDef[];
}
export const DEFAULT_CATALOG: Catalog = { plans: PLANS, addons: ADDONS };

export const getPlan = (key: string, catalog: Catalog = DEFAULT_CATALOG): PlanDef | undefined => catalog.plans.find((p) => p.key === key);
export const getAddon = (key: string, catalog: Catalog = DEFAULT_CATALOG): AddonDef | undefined => catalog.addons.find((a) => a.key === key);

// ------------------------------------------------------------------ estimator

export interface EstimateInput {
  planKey: string;
  interval: BillingInterval;
  userCount: number;
  /** addon key -> quantity (>= 1). Non-quantifiable add-ons use 1. */
  addons: Readonly<Record<string, number>>;
}

export type EstimateLineKind = 'setup' | 'addon' | 'hosting' | 'users' | 'license' | 'renewal';

export interface EstimateLine {
  kind: EstimateLineKind;
  /** Plan key or add-on key, used to look up the translated label. */
  ref: string;
  quantity: number;
  unitCents: number;
  totalCents: number;
  recurring: boolean;
}

export interface Estimate {
  planKey: string;
  model: PlanModel;
  lines: EstimateLine[];
  /** One-time part of the price (setup, license, one-time add-ons). */
  oneTimeCents: number;
  /** Recurring total per `interval` (hosting, extra users, recurring add-ons). */
  recurringCents: number;
  /**
   * What the first invoice charges, i.e. what is due up front: the one-time part PLUS the first period of
   * everything recurring (managed hosting is billed in advance). The recurring invoice then starts one period later.
   */
  dueNowCents: number;
  interval: BillingInterval;
  /** First-year total cost of ownership. */
  firstYearCents: number;
}

const clampQty = (n: number | undefined): number =>
  Number.isFinite(n) ? Math.max(0, Math.min(999, Math.trunc(n as number))) : 0;

export function estimate(input: EstimateInput, catalog: Catalog = DEFAULT_CATALOG): Estimate {
  const plan = getPlan(input.planKey, catalog);
  if (!plan) throw new Error(`Unknown plan: ${input.planKey}`);
  const lines: EstimateLine[] = [];
  const interval: BillingInterval = plan.model === 'MANAGED_HYBRID' ? input.interval : 'ANNUAL';

  if (plan.model === 'PERPETUAL_LICENSE') {
    lines.push({ kind: 'license', ref: plan.key, quantity: 1, unitCents: plan.licenseCents!, totalCents: plan.licenseCents!, recurring: false });
  } else {
    lines.push({ kind: 'setup', ref: plan.key, quantity: 1, unitCents: plan.setupCents!, totalCents: plan.setupCents!, recurring: false });
    const base = interval === 'MONTHLY' ? plan.hostingMonthlyCents! : plan.hostingAnnualCents!;
    lines.push({ kind: 'hosting', ref: plan.key, quantity: 1, unitCents: base, totalCents: base, recurring: true });

    const users = clampQty(input.userCount);
    const extraUsers = Math.max(0, users - (plan.includedUsers ?? 0));
    const blocks = Math.ceil(extraUsers / USER_BLOCK_SIZE);
    if (blocks > 0) {
      const monthlyPerBlock = Math.round((plan.hostingMonthlyCents! * USER_BLOCK_SURCHARGE_PCT) / 100);
      const perBlock = interval === 'MONTHLY' ? monthlyPerBlock : monthlyPerBlock * ANNUAL_MONTHS_BILLED;
      lines.push({ kind: 'users', ref: plan.key, quantity: blocks, unitCents: perBlock, totalCents: perBlock * blocks, recurring: true });
    }
  }

  for (const [key, rawQty] of Object.entries(input.addons)) {
    const addon = getAddon(key, catalog);
    if (!addon || (addon.appliesTo && addon.appliesTo !== plan.model)) continue;
    const quantity = addon.quantifiable ? clampQty(rawQty) : rawQty > 0 ? 1 : 0;
    if (quantity === 0) continue;
    lines.push({
      kind: 'addon',
      ref: key,
      quantity,
      unitCents: addon.amountCents,
      totalCents: addon.amountCents * quantity,
      recurring: addon.kind === 'RECURRING_ANNUAL',
    });
  }

  const oneTimeCents = lines.filter((l) => !l.recurring).reduce((s, l) => s + l.totalCents, 0);
  const recurringCents = lines.filter((l) => l.recurring).reduce((s, l) => s + l.totalCents, 0);
  const recurringYear =
    plan.model === 'MANAGED_HYBRID' && interval === 'MONTHLY' ? recurringCents * 12 : recurringCents;
  return {
    planKey: plan.key,
    model: plan.model,
    lines,
    oneTimeCents,
    recurringCents,
    dueNowCents: oneTimeCents + recurringCents,
    interval,
    firstYearCents: oneTimeCents + recurringYear,
  };
}

/** Annual saving of paying hosting yearly instead of monthly, in cents. */
export function annualSavingCents(plan: PlanDef): number {
  if (!plan.hostingMonthlyCents || !plan.hostingAnnualCents) return 0;
  return plan.hostingMonthlyCents * 12 - plan.hostingAnnualCents;
}

// ------------------------------------------------------------------ building a catalog from stored prices

/** Price kinds as stored in `PricingPrice.kind`. */
export type PriceKindName = 'LICENSE_ONE_TIME' | 'SETUP_FEE' | 'HOSTING_MONTHLY' | 'HOSTING_ANNUAL' | 'SUPPORT_RENEWAL_ANNUAL';

/** Prices a plan must have (in USD, active) before it can be sold. */
export const REQUIRED_PRICE_KINDS: Record<PlanModel, readonly PriceKindName[]> = {
  PERPETUAL_LICENSE: ['LICENSE_ONE_TIME'],
  MANAGED_HYBRID: ['SETUP_FEE', 'HOSTING_MONTHLY', 'HOSTING_ANNUAL'],
};
/** Every price kind a plan of each model may carry. */
export const ALLOWED_PRICE_KINDS: Record<PlanModel, readonly PriceKindName[]> = {
  PERPETUAL_LICENSE: ['LICENSE_ONE_TIME', 'SUPPORT_RENEWAL_ANNUAL'],
  MANAGED_HYBRID: ['SETUP_FEE', 'HOSTING_MONTHLY', 'HOSTING_ANNUAL'],
};

/** Add-on units the estimator understands (`PricingAddon.unit`). Anything else is not accepted by the admin API. */
export const ADDON_UNIT_LABELS = ['flat', 'per installation', 'per gateway', 'per day', 'per year'] as const;
const UNIT_BY_LABEL: Record<string, AddonUnit> = {
  flat: 'flat',
  'per installation': 'perInstallation',
  'per gateway': 'perGateway',
  'per day': 'perDay',
  'per year': 'perYear',
};
const QUANTIFIABLE_UNITS: readonly AddonUnit[] = ['perInstallation', 'perGateway', 'perDay'];
/** Add-on kinds the estimator can bill. (`RECURRING_MONTHLY` exists in the schema but has no estimator rule.) */
export const SUPPORTED_ADDON_KINDS = ['ONE_TIME', 'RECURRING_ANNUAL'] as const;

export interface CatalogPlanRow {
  key: string;
  model: PlanModel;
  isFeatured?: boolean | null;
  includesSourceCode?: boolean | null;
  maxInstallations?: number | null;
  includedUsers?: number | null;
  name?: string | null;
  tagline?: string | null;
  features?: unknown;
  translations?: unknown;
  prices: readonly { kind: string; currencyCode?: string | null; amountCents: number }[];
}
export interface CatalogAddonRow {
  key: string;
  kind: string;
  appliesTo?: PlanModel | null;
  unit?: string | null;
  currencyCode?: string | null;
  amountCents: number;
  name?: string | null;
  translations?: unknown;
}

export interface BuiltCatalog {
  catalog: Catalog;
  /** Plans that exist and are active but lack a required price: they cannot be sold until the admin completes them. */
  incompletePlans: string[];
  /** Add-ons the estimator cannot bill (unsupported kind, bad amount). */
  skippedAddons: string[];
}

const isCents = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

/**
 * Turns stored plan and add-on rows (active ones only; USD only: documents are posted in the base
 * currency) into the catalog `estimate()` prices with. Used by the API (rows from the database) and the
 * website (rows from `/api/public/plans`), so both always agree. A plan missing a required price is
 * reported in `incompletePlans` and left out instead of producing a wrong or NaN price.
 */
export function buildCatalog(planRows: readonly CatalogPlanRow[], addonRows: readonly CatalogAddonRow[]): BuiltCatalog {
  const plans: PlanDef[] = [];
  const incompletePlans: string[] = [];
  for (const row of planRows) {
    const cents = (kind: PriceKindName) => row.prices.find((p) => p.kind === kind && (p.currencyCode ?? 'USD') === 'USD' && isCents(p.amountCents))?.amountCents;
    if (!REQUIRED_PRICE_KINDS[row.model].every((k) => cents(k) !== undefined)) {
      incompletePlans.push(row.key);
      continue;
    }
    const included = row.includedUsers ?? undefined;
    if (row.model === 'MANAGED_HYBRID' && included === undefined) {
      // Without it every user would be billed as an extra block: not safe to sell.
      incompletePlans.push(row.key);
      continue;
    }
    const translations = row.translations && typeof row.translations === 'object' ? (row.translations as PlanDisplay['translations']) : undefined;
    const display: PlanDisplay | undefined = row.name ? { name: row.name, tagline: row.tagline ?? null, features: strings(row.features), translations } : undefined;
    plans.push({
      key: row.key,
      model: row.model,
      featured: !!row.isFeatured,
      includesSourceCode: !!row.includesSourceCode,
      maxInstallations: row.model === 'PERPETUAL_LICENSE' ? (row.maxInstallations ?? 1) : undefined,
      licenseCents: cents('LICENSE_ONE_TIME'),
      renewalAnnualCents: cents('SUPPORT_RENEWAL_ANNUAL'),
      setupCents: cents('SETUP_FEE'),
      hostingMonthlyCents: cents('HOSTING_MONTHLY'),
      hostingAnnualCents: cents('HOSTING_ANNUAL'),
      includedUsers: row.model === 'MANAGED_HYBRID' ? included : undefined,
      display,
    });
  }

  const addons: AddonDef[] = [];
  const skippedAddons: string[] = [];
  for (const row of addonRows) {
    const kind = (SUPPORTED_ADDON_KINDS as readonly string[]).includes(row.kind) ? (row.kind as AddonDef['kind']) : null;
    const unit = UNIT_BY_LABEL[(row.unit ?? 'flat').trim().toLowerCase()] ?? null;
    if (!kind || !unit || !isCents(row.amountCents) || (row.currencyCode ?? 'USD') !== 'USD') {
      skippedAddons.push(row.key);
      continue;
    }
    const translations = row.translations && typeof row.translations === 'object' ? (row.translations as AddonDisplay['translations']) : undefined;
    addons.push({
      key: row.key, kind, appliesTo: row.appliesTo ?? undefined, amountCents: row.amountCents, unit, quantifiable: QUANTIFIABLE_UNITS.includes(unit),
      display: row.name ? { name: row.name, translations } : undefined,
    });
  }
  return { catalog: { plans, addons }, incompletePlans, skippedAddons };
}
