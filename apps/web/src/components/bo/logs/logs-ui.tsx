'use client';

import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/form';

/** RFC 4180 CSV with a guard against spreadsheet formula injection (cells starting with = + - @ get a leading apostrophe). */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    const numeric = typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(s);
    const safe = !numeric && /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Text input that reports its value 300 ms after the user stops typing (filters must not fire a request per keystroke). */
export function DebouncedInput({ value, onChange, label, placeholder, className }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; className?: string }) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  useEffect(() => {
    if (local === value) return;
    const id = setTimeout(() => onChange(local), 300);
    return () => clearTimeout(id);
  }, [local, value, onChange]);
  return <Input value={local} onChange={(e) => setLocal(e.target.value)} aria-label={label} placeholder={placeholder ?? label} className={className ?? 'h-9 w-full sm:w-40'} />;
}

/** `YYYY-MM-DD` date filter with a visible label. */
export function DateFilter({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>{label}</span>
      <Input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-[9.5rem]" />
    </label>
  );
}

/** Compact native select used in toolbars (always labelled). */
export function FilterSelect({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 rounded-lg border border-border-strong bg-surface px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </select>
  );
}
