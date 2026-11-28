'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleDollarSign, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { formatMoney } from '@/lib/format';
import { EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, useCan, useConfirm, useResource } from '@/components/bo';
import { AddonFormSheet, type Addon } from './pricing-addon-form';
import { PlanFormSheet, type Plan } from './pricing-plan-form';
import { PricesSheet } from './pricing-prices-sheet';
import { useCodedMutation } from './platform2-ui';

function ListSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-56 w-full" />
      ))}
    </div>
  );
}

export function PricingView() {
  const t = useTranslations('bo.platform.pricing');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const canManage = useCan('pricing_plan:manage');
  const plans = useResource<Plan[]>('platform-pricing', '/licensing/pricing/plans');
  const addons = useResource<Addon[]>('platform-pricing', '/licensing/pricing/addons');
  const [tab, setTab] = useState<'plans' | 'addons'>('plans');
  const [planSheet, setPlanSheet] = useState<{ plan: Plan | null } | null>(null);
  const [pricesFor, setPricesFor] = useState<string | null>(null);
  const [addonSheet, setAddonSheet] = useState<{ addon: Addon | null } | null>(null);

  const codes = { PLAN_IN_USE: t('errors.PLAN_IN_USE'), ADDON_IN_USE: t('errors.ADDON_IN_USE'), PRICE_IN_USE: t('errors.PRICE_IN_USE') };
  const deletePlan = useCodedMutation<string>({ resource: 'platform-pricing', codes, successMessage: t('toast.planDeleted'), mutationFn: (id) => api(`/licensing/pricing/plans/${id}`, { method: 'DELETE' }) });
  const deleteAddon = useCodedMutation<string>({ resource: 'platform-pricing', codes, successMessage: t('toast.addonDeleted'), mutationFn: (id) => api(`/licensing/pricing/addons/${id}`, { method: 'DELETE' }) });

  const onDeletePlan = async (p: Plan) => {
    if (await confirm({ danger: true, title: t('plans.deleteTitle', { name: p.name }), body: t('plans.deleteBody') })) deletePlan.mutate(p.id);
  };
  const onDeleteAddon = async (a: Addon) => {
    if (await confirm({ danger: true, title: t('addons.deleteTitle', { name: a.name }), body: t('addons.deleteBody') })) deleteAddon.mutate(a.id);
  };

  const pricesPlan = plans.data?.find((p) => p.id === pricesFor) ?? null;

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage ? (
            tab === 'plans' ? (
              <Button size="sm" onClick={() => setPlanSheet({ plan: null })}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('plans.new')}
              </Button>
            ) : (
              <Button size="sm" onClick={() => setAddonSheet({ addon: null })}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('addons.new')}
              </Button>
            )
          ) : null
        }
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as 'plans' | 'addons')}>
        <TabsList aria-label={t('title')}>
          <TabsTrigger value="plans">{t('tabs.plans')}</TabsTrigger>
          <TabsTrigger value="addons">{t('tabs.addons')}</TabsTrigger>
        </TabsList>

        <TabsContent value="plans">
          {plans.isLoading ? (
            <ListSkeleton />
          ) : plans.isError ? (
            <ErrorState error={plans.error} onRetry={() => void plans.refetch()} />
          ) : !plans.data?.length ? (
            <EmptyState title={t('plans.empty')}>{t('plans.emptyBody')}</EmptyState>
          ) : (
            <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {plans.data.map((p) => (
                <li key={p.id}>
                  <Card className="flex h-full flex-col">
                    <CardContent className="flex flex-1 flex-col gap-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h2 className="font-display text-base font-bold">{p.name}</h2>
                          <p className="font-mono text-xs text-muted-foreground">{p.key}</p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-1">
                          <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} label={p.isActive ? tc('fields.active') : tc('fields.inactive')} />
                          {p.isFeatured ? <Badge tone="brand">{t('plans.featured')}</Badge> : null}
                        </div>
                      </div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t(`model.${p.model}`)}</p>
                      {p.tagline ? <p className="text-sm text-muted-foreground">{p.tagline}</p> : null}
                      {p.isActive && p.missing?.length ? (
                        <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs font-medium">
                          {t('plans.notSellable', { items: p.missing.map((m) => (m === 'INCLUDED_USERS' ? t('plans.includedUsers') : t(`priceKind.${m as 'SETUP_FEE'}`))).join(', ') })}
                        </p>
                      ) : null}
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                        <dt className="text-muted-foreground">{t('plans.installations')}</dt>
                        <dd className="tabular text-right font-semibold">{p.maxInstallations ?? '-'}</dd>
                        <dt className="text-muted-foreground">{p.model === 'MANAGED_HYBRID' ? t('plans.includedUsers') : t('plans.users')}</dt>
                        <dd className="tabular text-right font-semibold">{p.model === 'MANAGED_HYBRID' ? (p.includedUsers ?? '-') : (p.maxUsers ?? t('plans.unlimited'))}</dd>
                        <dt className="text-muted-foreground">{t('plans.updates')}</dt>
                        <dd className="tabular text-right font-semibold">{t('plans.months', { count: p.includedUpdateMonths })}</dd>
                        <dt className="text-muted-foreground">{t('plans.support')}</dt>
                        <dd className="text-right font-semibold">{p.supportLevel ?? '-'}</dd>
                      </dl>
                      <div className="flex flex-wrap gap-1.5">
                        {p.includesSourceCode ? <Badge tone="neutral">{t('plans.sourceCode')}</Badge> : null}
                        {p.whiteLabel ? <Badge tone="neutral">{t('plans.whiteLabel')}</Badge> : null}
                      </div>
                      <div className="mt-auto border-t border-border pt-3">
                        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('plans.prices')}</p>
                        {p.prices.length ? (
                          <ul className="space-y-1 text-sm">
                            {p.prices.map((pr) => (
                              <li key={pr.id} className="flex items-baseline justify-between gap-2">
                                <span className={pr.isActive ? '' : 'text-muted-foreground line-through'}>{t(`priceKind.${pr.kind}`)}</span>
                                <span className="tabular font-semibold">
                                  {formatMoney(pr.amount, pr.currencyCode)}
                                  {pr.isActive ? null : <span className="ml-1.5 text-xs font-normal text-muted-foreground">({tc('fields.inactive')})</span>}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-muted-foreground">{t('plans.noPrices')}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" onClick={() => setPricesFor(p.id)}>
                          <CircleDollarSign className="h-4 w-4" aria-hidden="true" />
                          {t('plans.managePrices')}
                        </Button>
                        {canManage ? (
                          <>
                            <Button variant="outline" size="sm" onClick={() => setPlanSheet({ plan: p })} aria-label={t('plans.editAria', { name: p.name })}>
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                              {tc('actions.edit')}
                            </Button>
                            <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => void onDeletePlan(p)} disabled={deletePlan.isPending} aria-label={t('plans.deleteAria', { name: p.name })}>
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>

        <TabsContent value="addons">
          {addons.isLoading ? (
            <ListSkeleton />
          ) : addons.isError ? (
            <ErrorState error={addons.error} onRetry={() => void addons.refetch()} />
          ) : !addons.data?.length ? (
            <EmptyState title={t('addons.empty')}>{t('addons.emptyBody')}</EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
              <table className="w-full min-w-[40rem] border-collapse text-sm">
                <caption className="sr-only">{t('tabs.addons')}</caption>
                <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('addons.cols.name')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('addons.cols.kind')}</th>
                    <th scope="col" className="hidden px-3 py-2.5 text-left font-semibold md:table-cell">{t('addons.cols.appliesTo')}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('addons.cols.price')}</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('addons.cols.status')}</th>
                    {canManage ? <th scope="col" className="px-3 py-2.5 text-right font-semibold"><span className="sr-only">{tc('actions.actions')}</span></th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {addons.data.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{a.name}</div>
                        <div className="font-mono text-xs text-muted-foreground">{a.key}</div>
                      </td>
                      <td className="px-3 py-2.5">{t(`addonKind.${a.kind}`)}</td>
                      <td className="hidden px-3 py-2.5 md:table-cell">{a.appliesTo ? t(`model.${a.appliesTo}`) : t('addonForm.bothModels')}</td>
                      <td className="tabular px-3 py-2.5 text-right font-semibold">
                        {formatMoney(a.amount, a.currencyCode)}
                        {a.unit ? <span className="block text-xs font-normal text-muted-foreground">{a.unit}</span> : null}
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={a.isActive ? 'ACTIVE' : 'INACTIVE'} label={a.isActive ? tc('fields.active') : tc('fields.inactive')} />
                      </td>
                      {canManage ? (
                        <td className="whitespace-nowrap px-3 py-2.5 text-right">
                          <Button variant="ghost" size="sm" className="h-8" onClick={() => setAddonSheet({ addon: a })} aria-label={t('addons.editAria', { name: a.name })}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button variant="ghost" size="sm" className="h-8 text-danger hover:text-danger" onClick={() => void onDeleteAddon(a)} disabled={deleteAddon.isPending} aria-label={t('addons.deleteAria', { name: a.name })}>
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <PlanFormSheet open={planSheet !== null} onOpenChange={(o) => !o && setPlanSheet(null)} plan={planSheet?.plan ?? null} />
      <PricesSheet open={pricesFor !== null} onOpenChange={(o) => !o && setPricesFor(null)} plan={pricesPlan} canManage={canManage} />
      <AddonFormSheet open={addonSheet !== null} onOpenChange={(o) => !o && setAddonSheet(null)} addon={addonSheet?.addon ?? null} />
    </>
  );
}
