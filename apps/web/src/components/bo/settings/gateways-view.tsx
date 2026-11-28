'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Banknote, CheckCircle2, ChevronDown, CreditCard, KeyRound, Landmark, Pencil, Plus, QrCode, Smartphone, Star, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { EmptyState, ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { GatewayFormSheet } from './gateways-form-sheet';
import { ALL_PROVIDERS, chooseDefault, isOnline, patchGateway, type Gateway, type GatewayMode, type Provider } from './gateways-types';
import { CopyButton, Mono, useNotifyError } from './settings2-ui';

const ICONS: Record<Provider, typeof CreditCard> = { STRIPE: CreditCard, PAYPAL: Wallet, BANK_TRANSFER: Landmark, LOCAL_QR: QrCode, E_WALLET: Smartphone, CASH: Banknote };

function useOrigin() {
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  return origin;
}

function GatewayCard({ g, all, canManage, onEdit }: { g: Gateway; all: Gateway[]; canManage: boolean; onEdit: () => void }) {
  const t = useTranslations('bo.settings.gateways');
  const confirm = useConfirm();
  const origin = useOrigin();
  const notify = useNotifyError({ BANK_ACCOUNT_NOT_FOUND: t('codes.BANK_ACCOUNT_NOT_FOUND') });
  const Icon = ICONS[g.provider];
  const online = isOnline(g.provider);
  const webhookUrl = `${origin}/api/webhooks/gateways/${g.provider}/${g.id}`;

  const toggle = useApiMutation<boolean>({
    resource: 'gateways',
    silentError: true,
    mutationFn: (next) => patchGateway(g, { isActive: next }),
    successMessage: (_r, next) => (next ? t('toast.enabled') : t('toast.disabled')),
  });
  const setMode = useApiMutation<GatewayMode>({ resource: 'gateways', silentError: true, mutationFn: (mode) => patchGateway(g, { mode }), successMessage: t('toast.modeChanged') });
  const makeDefault = useApiMutation<void>({ resource: 'gateways', silentError: true, mutationFn: () => chooseDefault(g, all), successMessage: t('toast.defaultSet') });

  const switchMode = async () => {
    if (g.mode === 'TEST') {
      if (!(await confirm({ title: t('live.title'), body: t('live.body', { name: g.displayName }), confirmLabel: t('live.action') }))) return;
      setMode.mutate('LIVE', { onError: notify });
    } else setMode.mutate('TEST', { onError: notify });
  };
  const busy = toggle.isPending || setMode.isPending || makeDefault.isPending;

  return (
    <Card className="flex flex-col p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-tint text-brand-primary">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-base font-bold">{g.displayName}</h2>
          <p className="text-xs text-muted-foreground">
            {t(`providers.${g.provider}`)} · {online ? t('kind.online') : t('kind.manual')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={g.isActive} disabled={!canManage || busy} onCheckedChange={(v) => toggle.mutate(v, { onError: notify })} aria-label={t('card.enabledLabel', { name: g.displayName })} />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Badge tone={g.isActive ? 'success' : 'neutral'}>{g.isActive ? t('card.enabled') : t('card.disabled')}</Badge>
        {g.isDefault ? (
          <Badge tone="brand">
            <Star className="h-3 w-3" aria-hidden="true" />
            {t('card.isDefault')}
          </Badge>
        ) : null}
        {online ? <Badge tone={g.mode === 'LIVE' ? 'warning' : 'info'}>{t(`card.mode.${g.mode}`)}</Badge> : null}
        {online ? (
          <Badge tone={g.hasCredentials ? 'success' : 'danger'}>
            {g.hasCredentials ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <KeyRound className="h-3 w-3" aria-hidden="true" />}
            {g.hasCredentials ? t('card.configured') : t('card.notConfigured')}
          </Badge>
        ) : null}
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        {t('card.currencies')}: {g.supportedCurrencies.length ? g.supportedCurrencies.join(', ') : t('card.allCurrencies')}
      </p>

      {online ? (
        <div className="mt-3 rounded-lg border border-border bg-surface-sunken p-2.5">
          <p className="text-xs font-semibold">{t('card.webhookUrl')}</p>
          <Mono className="mt-1 block break-all">{webhookUrl}</Mono>
          <p className="mt-1.5 text-xs text-muted-foreground">{t('card.webhookHelp')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <CopyButton value={webhookUrl} label={t('card.copy')} copiedLabel={t('card.copied')} failedLabel={t('card.copyFailed')} />
          </div>
        </div>
      ) : null}

      {canManage ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" size="sm" onClick={onEdit}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
            {t('card.edit')}
          </Button>
          {!g.isDefault ? (
            <Button type="button" variant="ghost" size="sm" disabled={busy || !g.isActive} onClick={() => makeDefault.mutate(undefined, { onError: notify })}>
              <Star className="h-4 w-4" aria-hidden="true" />
              {t('card.setDefault')}
            </Button>
          ) : null}
          {online ? (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void switchMode()}>
              {g.mode === 'TEST' ? t('card.switchLive') : t('card.switchTest')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

export function GatewaysView() {
  const t = useTranslations('bo.settings.gateways');
  const canManage = useCan('payment_gateway:manage');
  const q = useResource<Gateway[]>('gateways', '/gateways');
  const [sheet, setSheet] = useState<{ provider: Provider; gateway: Gateway | null } | null>(null);
  // Keep the last provider while the sheet animates out.
  const [lastSheet, setLastSheet] = useState<{ provider: Provider; gateway: Gateway | null }>({ provider: 'BANK_TRANSFER', gateway: null });
  const openSheet = (s: { provider: Provider; gateway: Gateway | null }) => {
    setLastSheet(s);
    setSheet(s);
  };

  const gateways = q.data ?? [];
  const add = canManage ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('add')}
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ALL_PROVIDERS.map((p) => {
          const Icon = ICONS[p];
          return (
            <DropdownMenuItem key={p} onSelect={() => openSheet({ provider: p, gateway: null })}>
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              {t(`providers.${p}`)}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={add} />
      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-56 w-full rounded-xl" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : gateways.length === 0 ? (
        <EmptyState title={t('emptyTitle')} action={add}>
          {t('emptyBody')}
        </EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {gateways.map((g) => (
            <GatewayCard key={g.id} g={g} all={gateways} canManage={canManage} onEdit={() => openSheet({ provider: g.provider, gateway: g })} />
          ))}
        </div>
      )}
      <GatewayFormSheet open={sheet !== null} onOpenChange={(o) => !o && setSheet(null)} provider={lastSheet.provider} gateway={lastSheet.gateway} all={gateways} />
    </div>
  );
}
