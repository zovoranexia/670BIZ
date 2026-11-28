'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ArrowLeftRight, Boxes, Coins, PackagePlus, SlidersHorizontal, Warehouse } from 'lucide-react';
import { ErrorState, PageHeader, StatCard, useCan, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatMoney } from '@/lib/format';
import { formatQty, useInventoryLookups } from './inventory-shared';
import { StockActionSheet } from './stock-forms';
import { LowStockTable, StockLevelsTable, StockMovementsTable } from './stock-tables';

interface Summary {
  totalValue: string;
  totalUnits: string;
  trackedProducts: number;
  lowStockCount: number;
  warehouses: { id: string; name: string; code: string; units: string; value: string; products: number }[];
}

export function StockView() {
  const t = useTranslations('bo.inventory');
  const canAdjust = useCan('stock:adjust');
  const summary = useResource<Summary & { currency?: string }>('stock', '/inventory/stock/summary');
  const lookups = useInventoryLookups();
  const [mode, setMode] = useState<'adjust' | 'opening' | 'transfer' | null>(null);
  const cur = lookups.data?.currency ?? 'USD';
  const s = summary.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('stock.title')}
        subtitle={t('stock.subtitle')}
        actions={
          canAdjust ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setMode('opening')}>
                <PackagePlus className="h-4 w-4" aria-hidden="true" /> {t('stock.opening')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setMode('transfer')}>
                <ArrowLeftRight className="h-4 w-4" aria-hidden="true" /> {t('stock.transfer')}
              </Button>
              <Button size="sm" onClick={() => setMode('adjust')}>
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" /> {t('stock.adjust')}
              </Button>
            </>
          ) : null
        }
      />
      {summary.isError ? (
        <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={t('stock.kpi.value')} value={s ? formatMoney(s.totalValue, cur) : undefined} loading={summary.isLoading} icon={Coins} hint={t('detail.atAverageCost')} />
          <StatCard label={t('stock.kpi.units')} value={s ? formatQty(s.totalUnits) : undefined} loading={summary.isLoading} icon={Boxes} />
          <StatCard label={t('stock.kpi.tracked')} value={s ? String(s.trackedProducts) : undefined} loading={summary.isLoading} icon={Warehouse} hint={s ? t('stock.kpi.warehouses', { count: s.warehouses.length }) : undefined} />
          <StatCard label={t('stock.kpi.low')} value={s ? String(s.lowStockCount) : undefined} loading={summary.isLoading} icon={AlertTriangle} tone={s && s.lowStockCount > 0 ? 'warning' : 'default'} />
        </div>
      )}

      <Tabs defaultValue="levels">
        <TabsList className="flex-wrap">
          <TabsTrigger value="levels">{t('stock.tabs.levels')}</TabsTrigger>
          <TabsTrigger value="movements">{t('stock.tabs.movements')}</TabsTrigger>
          <TabsTrigger value="low">
            {t('stock.tabs.low')}
            {s && s.lowStockCount > 0 ? <span className="ml-1.5 rounded-full bg-warning-soft px-1.5 text-xs text-warning">{s.lowStockCount}</span> : null}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="levels">
          <StockLevelsTable />
        </TabsContent>
        <TabsContent value="movements">
          <StockMovementsTable />
        </TabsContent>
        <TabsContent value="low">
          <LowStockTable />
        </TabsContent>
      </Tabs>

      {mode ? <StockActionSheet mode={mode} open onOpenChange={(o) => (o ? undefined : setMode(null))} /> : null}
    </div>
  );
}
