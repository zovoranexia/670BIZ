'use client';

import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ALL_PERMISSIONS, APP_MODULES, type AppModuleKey, type PermissionDef } from '@670biz/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { humanize } from './settings2-ui';

/**
 * Grouped permission checklist (module > resource > action). Only permissions the caller holds are offered,
 * because the API refuses keys broader than their creator.
 */
export function ScopePicker({ value, onChange, available, invalid, describedBy }: { value: string[]; onChange: (next: string[]) => void; available: ReadonlySet<string>; invalid?: boolean; describedBy?: string }) {
  const t = useTranslations('bo.settings.apiKeys');
  const [filter, setFilter] = useState('');
  const baseId = useId();
  const selected = useMemo(() => new Set(value), [value]);

  const actionLabel = (a: string) => (t.has(`actions.${a}` as 'actions.read') ? t(`actions.${a}` as 'actions.read') : humanize(a));

  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const byModule = new Map<AppModuleKey, Map<string, PermissionDef[]>>();
    for (const p of ALL_PERMISSIONS) {
      if (!available.has(p.key)) continue;
      if (needle && !p.key.toLowerCase().includes(needle) && !humanize(p.resource).toLowerCase().includes(needle) && !actionLabel(p.action).toLowerCase().includes(needle)) continue;
      const resources = byModule.get(p.module) ?? new Map<string, PermissionDef[]>();
      resources.set(p.resource, [...(resources.get(p.resource) ?? []), p]);
      byModule.set(p.module, resources);
    }
    return APP_MODULES.filter((m) => byModule.has(m)).map((m) => ({ module: m, resources: [...byModule.get(m)!.entries()] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, available, t]);

  const toggle = (key: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    onChange([...next]);
  };
  const toggleMany = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    onChange([...next]);
  };
  const visibleKeys = groups.flatMap((g) => g.resources.flatMap(([, ps]) => ps.map((p) => p.key as string)));

  if (available.size === 0) return <p className="rounded-lg border border-dashed border-border-strong p-4 text-sm text-muted-foreground">{t('picker.unavailable')}</p>;

  return (
    <div className="space-y-3" aria-describedby={describedBy} aria-invalid={invalid || undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('picker.filter')} aria-label={t('picker.filter')} className="h-9 w-full sm:w-56" />
        <Button type="button" variant="outline" size="sm" onClick={() => toggleMany(visibleKeys, true)}>
          {t('picker.selectAll')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])} disabled={value.length === 0}>
          {t('picker.clearAll')}
        </Button>
        <span role="status" aria-live="polite" className="text-xs text-muted-foreground tabular">
          {t('picker.selected', { count: value.length })}
        </span>
      </div>

      <div className={`max-h-[22rem] space-y-3 overflow-y-auto rounded-lg border p-3 ${invalid ? 'border-danger' : 'border-border'}`}>
        {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t('picker.none')}</p> : null}
        {groups.map((g) => {
          const keys = g.resources.flatMap(([, ps]) => ps.map((p) => p.key as string));
          const allOn = keys.every((k) => selected.has(k));
          return (
            <fieldset key={g.module} className="min-w-0">
              <legend className="flex w-full items-center justify-between gap-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                <span>{t(`modules.${g.module}` as 'modules.CORE')}</span>
                <button
                  type="button"
                  onClick={() => toggleMany(keys, !allOn)}
                  className="rounded px-1.5 py-0.5 text-xs font-semibold normal-case tracking-normal text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={t('picker.groupAll', { module: t(`modules.${g.module}` as 'modules.CORE') })}
                  aria-pressed={allOn}
                >
                  {allOn ? t('picker.clearAll') : t('picker.selectAll')}
                </button>
              </legend>
              <ul className="mt-1.5 divide-y divide-border">
                {g.resources.map(([resource, perms]) => (
                  <li key={resource} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5">
                    <span className="w-40 shrink-0 text-sm font-medium">{humanize(resource)}</span>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {perms.map((p) => {
                        const id = `${baseId}-${p.key}`;
                        return (
                          <label key={p.key} htmlFor={id} className="flex cursor-pointer items-center gap-1.5 text-sm">
                            <input id={id} type="checkbox" checked={selected.has(p.key)} onChange={(e) => toggle(p.key, e.target.checked)} className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" />
                            {actionLabel(p.action)}
                          </label>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}
