'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Settings2, Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/form';
import { api } from '@/lib/http';
import { boKey, EmptyState, ErrorState, PageHeader, Skeleton, useCan } from '@/components/bo';
import type { Paged } from '@/components/bo';
import { OpenShiftPanel } from './shift-parts';
import { PosTill } from './pos-till';
import { RegistersSheet } from './registers-sheet';
import { safeStorage } from './pos-ui';
import type { Register, Session } from './pos-shared';
import type { PayAccount } from './pay-dialog';

const REGISTER_KEY = '670biz:pos:register';

/** Entry of /app/pos: choose a register, open a shift (opening float), then sell. */
export function PosView() {
  const t = useTranslations('bo.pos');
  const canManage = useCan('pos:manage');
  const qc = useQueryClient();
  const [registerId, setRegisterId] = useState('');
  const [registersOpen, setRegistersOpen] = useState(false);

  const registers = useQuery({ queryKey: boKey('pos-registers', 'active'), queryFn: () => api<Paged<Register> & { currencyCode: string }>('/pos/registers?active=true&pageSize=100') });
  const accounts = useQuery({ queryKey: boKey('pos-accounts'), queryFn: () => api<PayAccount[]>('/pos/payment-accounts'), staleTime: 5 * 60_000 });
  const items = registers.data?.items ?? [];
  const currency = registers.data?.currencyCode ?? 'USD';
  const register = items.find((r) => r.id === registerId) ?? null;

  // Remember the last register on this device; with a single register there is nothing to choose.
  useEffect(() => {
    if (!registers.data) return;
    const saved = safeStorage.get(REGISTER_KEY);
    if (registerId && items.some((r) => r.id === registerId)) return;
    const pick = items.find((r) => r.id === saved) ?? (items.length === 1 ? items[0] : undefined);
    setRegisterId(pick?.id ?? '');
  }, [registers.data, items, registerId]);

  const current = useQuery({
    queryKey: boKey('pos-session', register?.id),
    queryFn: () => api<{ session: Session | null }>(`/pos/sessions/current?registerId=${register!.id}`),
    enabled: !!register,
    refetchOnWindowFocus: true,
  });
  const session = current.data?.session ?? null;
  const refreshSession = () => {
    void qc.invalidateQueries({ queryKey: ['bo', 'pos-session'] });
    void qc.invalidateQueries({ queryKey: ['bo', 'pos-registers'] });
  };

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={session ? undefined : t('subtitle')}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            {items.length > 1 || (items.length === 1 && !register) ? (
              <div>
                <Label htmlFor="pos-register" className="mb-1 text-xs">
                  {t('register')}
                </Label>
                <Select
                  id="pos-register"
                  className="h-9 w-48"
                  value={registerId}
                  onChange={(e) => {
                    setRegisterId(e.target.value);
                    safeStorage.set(REGISTER_KEY, e.target.value);
                  }}
                >
                  <option value="">{t('chooseRegister')}</option>
                  {items.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                      {r.openSession ? ` (${t('shift.open_label')})` : ''}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
            {canManage ? (
              <Button size="sm" variant="outline" onClick={() => setRegistersOpen(true)}>
                <Settings2 className="h-4 w-4" aria-hidden="true" />
                {t('registers.manage')}
              </Button>
            ) : null}
          </div>
        }
      />

      {registers.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : registers.isError ? (
        <ErrorState error={registers.error} onRetry={() => void registers.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t('noRegisters')}
          action={
            canManage ? (
              <Button onClick={() => setRegistersOpen(true)}>
                <Store className="h-4 w-4" aria-hidden="true" />
                {t('registers.new')}
              </Button>
            ) : undefined
          }
        >
          {canManage ? t('noRegistersManager') : t('noRegistersCashier')}
        </EmptyState>
      ) : !register ? (
        <EmptyState title={t('chooseRegister')}>{t('chooseRegisterBody')}</EmptyState>
      ) : current.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : current.isError ? (
        <ErrorState error={current.error} onRetry={() => void current.refetch()} />
      ) : session ? (
        <PosTill key={session.id} register={register} session={session} currency={currency} onSessionChanged={refreshSession} />
      ) : (
        <OpenShiftPanel register={register} currency={currency} onOpened={refreshSession} />
      )}

      {canManage ? <RegistersSheet open={registersOpen} onOpenChange={setRegistersOpen} accounts={accounts.data ?? []} /> : null}
    </div>
  );
}
