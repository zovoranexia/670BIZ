'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type Json = unknown;
type Kind = 'added' | 'removed' | 'changed' | 'same';
interface DiffRow {
  path: string;
  kind: Kind;
  before?: string;
  after?: string;
}

const isObj = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Flattens nested objects/arrays into `a.b[0]` -> JSON text leaves, so any shape can be compared field by field. */
function flatten(v: Json, prefix = '', out: Map<string, string> = new Map()): Map<string, string> {
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (!keys.length && prefix) out.set(prefix, '{}');
    for (const k of keys) flatten(v[k], prefix ? `${prefix}.${k}` : k, out);
  } else if (Array.isArray(v)) {
    if (!v.length && prefix) out.set(prefix, '[]');
    v.forEach((x, i) => flatten(x, `${prefix}[${i}]`, out));
  } else {
    out.set(prefix || '(value)', JSON.stringify(v));
  }
  return out;
}

export function diffJson(before: Json, after: Json): DiffRow[] {
  const a = flatten(before);
  const b = flatten(after);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  return paths.map((path) => {
    const x = a.get(path);
    const y = b.get(path);
    if (x === undefined) return { path, kind: 'added', after: y };
    if (y === undefined) return { path, kind: 'removed', before: x };
    return x === y ? { path, kind: 'same', before: x, after: y } : { path, kind: 'changed', before: x, after: y };
  });
}

/** Activity-log `changes` is `{ before, after }` for updates, or any JSON for creates / custom events. */
export function splitChanges(changes: Json): { before: Json; after: Json } {
  if (isObj(changes) && ('before' in changes || 'after' in changes)) return { before: changes.before ?? {}, after: changes.after ?? {} };
  return { before: {}, after: changes ?? {} };
}

const SIGN: Record<Kind, string> = { added: '+', removed: '-', changed: '~', same: '=' };
const ROW_TONE: Record<Kind, string> = { added: 'bg-success-soft/60', removed: 'bg-danger-soft/60', changed: 'bg-warning-soft/60', same: '' };

/**
 * Accessible diff: every row carries a text marker (+ - ~) and a visually hidden label, so meaning never relies on colour.
 */
export function JsonDiff({ changes }: { changes: Json }) {
  const t = useTranslations('bo.logs.diff');
  const [showSame, setShowSame] = useState(false);
  const [raw, setRaw] = useState(false);
  const rows = useMemo(() => {
    const { before, after } = splitChanges(changes);
    return diffJson(before, after);
  }, [changes]);
  const shown = rows.filter((r) => showSame || r.kind !== 'same');
  const count = (k: Kind) => rows.filter((r) => r.kind === k).length;
  const sameCount = count('same');

  if (changes === null || changes === undefined || rows.length === 0) return <p className="text-sm text-muted-foreground">{t('none')}</p>;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('summary', { added: count('added'), removed: count('removed'), changed: count('changed') })}</p>
        <div className="flex gap-2">
          {sameCount > 0 && !raw ? (
            <Button type="button" variant="outline" size="sm" className="h-8" aria-pressed={showSame} onClick={() => setShowSame((v) => !v)}>
              {showSame ? t('hideUnchanged') : t('showUnchanged', { count: sameCount })}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" className="h-8" aria-pressed={raw} onClick={() => setRaw((v) => !v)}>
            {raw ? t('showDiff') : t('showRaw')}
          </Button>
        </div>
      </div>
      {raw ? (
        <pre tabIndex={0} className="max-h-96 overflow-auto rounded-lg border border-border bg-surface-sunken p-3 text-xs">{JSON.stringify(changes, null, 2)}</pre>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[28rem] border-collapse text-xs">
            <caption className="sr-only">{t('caption')}</caption>
            <thead className="bg-surface-sunken text-left uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="w-8 px-2 py-2"><span className="sr-only">{t('change')}</span></th>
                <th scope="col" className="px-2 py-2">{t('field')}</th>
                <th scope="col" className="px-2 py-2">{t('before')}</th>
                <th scope="col" className="px-2 py-2">{t('after')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border font-mono">
              {shown.length === 0 ? (
                <tr><td colSpan={4} className="px-2 py-3 font-sans text-muted-foreground">{t('onlyUnchanged')}</td></tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.path} className={cn('align-top', ROW_TONE[r.kind])}>
                    <td className="px-2 py-1.5 font-bold" aria-label={t(r.kind as 'added')}><span aria-hidden="true">{SIGN[r.kind]}</span></td>
                    <td className="break-all px-2 py-1.5">{r.path}</td>
                    <td className="break-all px-2 py-1.5">{r.before ?? <span className="font-sans text-muted-foreground">-</span>}</td>
                    <td className="break-all px-2 py-1.5">{r.after ?? <span className="font-sans text-muted-foreground">-</span>}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
