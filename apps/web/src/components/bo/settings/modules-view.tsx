'use client';

import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { APP_MODULES, TOGGLEABLE_MODULES } from '@670biz/shared';
import { ErrorState, PageHeader, Skeleton, boKey, useCan, useConfirm, useResource, useToast } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { SESSION_KEY } from '@/lib/session';
import { ReadOnlyNote, useSettingsError } from './settings-ui';

interface ModuleRow {
  module: string;
  enabled: boolean;
  updatedAt: string | null;
}

const MODULES_PATH = '/organization/modules';

export function ModulesView() {
  const t = useTranslations('bo.settings.modules');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const toast = useToast();
  const message = useSettingsError();
  const qc = useQueryClient();
  const canManage = useCan('organization:manage_modules');
  const q = useResource<ModuleRow[]>('modules', MODULES_PATH);
  const key = boKey('modules', 'one', MODULES_PATH);

  const toggle = useMutation<unknown, unknown, { module: string; enabled: boolean }, { previous?: ModuleRow[] }>({
    mutationFn: (v) => api(`${MODULES_PATH}/${v.module}`, { method: 'PATCH', body: { enabled: v.enabled } }),
    // Optimistic: flip immediately, roll back if the API refuses.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ModuleRow[]>(key);
      qc.setQueryData<ModuleRow[]>(key, (cur) => cur?.map((m) => (m.module === v.module ? { ...m, enabled: v.enabled } : m)));
      return { previous };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast.error(message(e));
    },
    onSuccess: (_r, v) => toast.success(v.enabled ? t('toast.enabled') : t('toast.disabled')),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: SESSION_KEY }); // nav + permissions depend on enabled modules
    },
  });

  const onToggle = async (m: ModuleRow, enabled: boolean) => {
    if (!enabled && !(await confirm({ title: t('confirm.disableTitle', { name: t(`names.${m.module}` as 'names.CORE') }), body: t('confirm.disableBody'), confirmLabel: t('disable'), danger: true }))) return;
    toggle.mutate({ module: m.module, enabled });
  };

  if (q.isError) return <><PageHeader title={t('title')} /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></>;

  const byModule = new Map((q.data ?? []).map((m) => [m.module, m]));
  const rows: ModuleRow[] = APP_MODULES.map((m) => byModule.get(m) ?? { module: m, enabled: m === 'CORE', updatedAt: null });

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {!canManage ? <ReadOnlyNote /> : null}
      {!q.data ? (
        <div className="space-y-2" aria-busy="true" aria-label={tc('table.loading')}>
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface shadow-sm" aria-label={t('title')}>
          {rows.map((m) => {
            const locked = m.module === 'CORE' || !(TOGGLEABLE_MODULES as readonly string[]).includes(m.module);
            const name = t(`names.${m.module}` as 'names.CORE');
            const labelId = `mod-label-${m.module}`;
            const descId = `mod-desc-${m.module}`;
            return (
              <li key={m.module} className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0">
                  <p id={labelId} className="flex flex-wrap items-center gap-2 font-semibold">
                    {name}
                    {locked ? (
                      <Badge tone="neutral"><Lock className="h-3 w-3" aria-hidden="true" />{t('alwaysOn')}</Badge>
                    ) : (
                      <Badge tone={m.enabled ? 'success' : 'neutral'}>{m.enabled ? t('on') : t('off')}</Badge>
                    )}
                  </p>
                  <p id={descId} className="mt-0.5 text-sm text-muted-foreground">{t(`descriptions.${m.module}` as 'descriptions.CORE')}</p>
                </div>
                <Switch
                  aria-labelledby={labelId}
                  aria-describedby={descId}
                  checked={m.enabled}
                  disabled={locked || !canManage}
                  onCheckedChange={(v) => void onToggle(m, v)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
