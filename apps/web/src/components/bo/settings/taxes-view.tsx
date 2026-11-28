'use client';

import { useTranslations } from 'next-intl';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader, useCan } from '@/components/bo';
import { CurrenciesTab } from './taxes-currencies';
import { NumberingTab } from './taxes-numbering';
import { TaxRatesTab } from './taxes-rates';

export function TaxesView() {
  const t = useTranslations('bo.settings.taxes');
  const canCurrencies = useCan('currency:read');
  const canNumbering = useCan('setting:read');
  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Tabs defaultValue="rates">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="rates">{t('tabs.rates')}</TabsTrigger>
          {canCurrencies ? <TabsTrigger value="currencies">{t('tabs.currencies')}</TabsTrigger> : null}
          {canNumbering ? <TabsTrigger value="numbering">{t('tabs.numbering')}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="rates">
          <TaxRatesTab />
        </TabsContent>
        {canCurrencies ? (
          <TabsContent value="currencies">
            <CurrenciesTab />
          </TabsContent>
        ) : null}
        {canNumbering ? (
          <TabsContent value="numbering">
            <NumberingTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
