'use client';

import { useQuery } from '@tanstack/react-query';
import { buildCatalog, type AddonDef, type Catalog, type CatalogAddonRow, type CatalogPlanRow, type PlanDef } from '@670biz/shared';
import { api } from './http';

/** GET /api/public/plans: the live price list entered in the backoffice (Platform > Pricing). */
interface PublicCatalogPayload {
  plans: CatalogPlanRow[];
  addons: CatalogAddonRow[];
}

/**
 * The catalog the website prices with. It comes from the same database rows the API invoices from, so what a
 * visitor sees (cards, estimator, checkout summary) is exactly what the order will charge. Nothing is shown
 * from built-in numbers: until it loads (or if it cannot) the callers render a loading/unavailable state.
 */
export function usePricingCatalog() {
  return useQuery<Catalog>({
    queryKey: ['public-pricing-catalog'],
    queryFn: async () => {
      const p = await api<PublicCatalogPayload>('/public/plans', { auth: false });
      return buildCatalog(p.plans, p.addons).catalog;
    },
    staleTime: 60_000,
  });
}

/** Minimal shape of next-intl's translator that we need (typed loosely: keys of plans created in the admin are dynamic). */
interface Translator {
  (key: never): string;
  has: (key: never) => boolean;
  raw: (key: never) => unknown;
}

/**
 * Plan names and copy: the translated copy shipped with the site for the standard plans, otherwise what was
 * entered in the backoffice (for the visitor's language first), so a plan created in the admin shows up
 * with its own name and features without any code change.
 */
export function planText(plan: PlanDef, tp: unknown, locale: string): { name: string; tagline: string; features: string[] } {
  const t = tp as Translator;
  const k = (suffix: string) => `plans.${plan.key}.${suffix}` as never;
  const own = plan.display?.translations?.[locale];
  return {
    name: t.has(k('name')) ? t(k('name')) : (own?.name ?? plan.display?.name ?? plan.key),
    tagline: t.has(k('tagline')) ? t(k('tagline')) : (own?.tagline ?? plan.display?.tagline ?? ''),
    features: t.has(k('features')) ? (t.raw(k('features')) as string[]) : [...(own?.features ?? plan.display?.features ?? [])],
  };
}

/** Add-on name: built-in translation if the site has one, otherwise the name from the backoffice. */
export function addonName(addon: Pick<AddonDef, 'key' | 'display'>, te: unknown, locale: string): string {
  const t = te as Translator;
  const key = `addonNames.${addon.key}` as never;
  if (t.has(key)) return t(key);
  return addon.display?.translations?.[locale]?.name ?? addon.display?.name ?? addon.key;
}
