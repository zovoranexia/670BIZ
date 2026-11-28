/**
 * Commercial catalogue + estimator math, shared by the marketing site (display,
 * estimator) and, in Phase 3, the API (authoritative quote/order totals).
 *
 * ALL amounts are integer USD cents: no floating point anywhere in money math.
 * The numbers below are SAMPLE prices (see docs/ARCHITECTURE.md A3); the DB seed
 * (`PricingPlan`/`PricingPrice`/`PricingAddon`) mirrors them and becomes the
 * source of truth once the pricing admin exists.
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
    setupCents: 99_000,
    hostingMonthlyCents: 14_900,
    hostingAnnualCents: 149_000,
    includedUsers: 25,
  },
  {
    key: 'managed-enterprise',
    model: 'MANAGED_HYBRID',
    featured: true,
    includesSourceCode: false,
    setupCents: 249_000,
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

export const getPlan = (key: string): PlanDef | undefined => PLANS.find((p) => p.key === key);
export const getAddon = (key: string): AddonDef | undefined => ADDONS.find((a) => a.key === key);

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
  /** One-time total due up front (setup, license, one-time add-ons). */
  oneTimeCents: number;
  /** Recurring total per `interval` (hosting, recurring add-ons). */
  recurringCents: number;
  interval: BillingInterval;
  /** First-year total cost of ownership. */
  firstYearCents: number;
}

const clampQty = (n: number | undefined): number =>
  Number.isFinite(n) ? Math.max(0, Math.min(999, Math.trunc(n as number))) : 0;

export function estimate(input: EstimateInput): Estimate {
  const plan = getPlan(input.planKey);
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
    const addon = getAddon(key);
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
    interval,
    firstYearCents: oneTimeCents + recurringYear,
  };
}

/** Annual saving of paying hosting yearly instead of monthly, in cents. */
export function annualSavingCents(plan: PlanDef): number {
  if (!plan.hostingMonthlyCents || !plan.hostingAnnualCents) return 0;
  return plan.hostingMonthlyCents * 12 - plan.hostingAnnualCents;
}
