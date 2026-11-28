'use client';

import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/**
 * Thin Recharts wrappers that read colours from the design tokens (CSS variables), so charts
 * follow light/dark automatically. Every chart must be paired with a text alternative by the
 * caller (a table, or `aria-label` on the wrapper) because SVG charts are not screen-reader friendly.
 */
const css = (v: string) => `rgb(var(${v}))`;
export const SERIES_COLORS = [css('--brand-primary'), css('--brand-accent-strong'), css('--info'), css('--success'), css('--warning'), css('--danger')];

const axisProps = { tick: { fontSize: 11, fill: 'rgb(var(--muted-foreground))' }, tickLine: false, axisLine: false } as const;
const tooltipStyle = {
  contentStyle: { background: 'rgb(var(--surface-raised))', border: '1px solid rgb(var(--border))', borderRadius: 12, fontSize: 12, boxShadow: 'none' },
  labelStyle: { fontWeight: 600 },
};

export interface Series {
  key: string;
  label: string;
  color?: string;
}

export function TrendChart({
  data,
  xKey,
  series,
  height = 260,
  format,
  ariaLabel,
}: {
  data: Record<string, string | number>[];
  xKey: string;
  series: Series[];
  height?: number;
  format?: (n: number) => string;
  ariaLabel: string;
}) {
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            {series.map((s, i) => (
              <linearGradient key={s.key} id={`bo-grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} stopOpacity={0.25} />
                <stop offset="100%" stopColor={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke="rgb(var(--border))" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey={xKey} {...axisProps} />
          <YAxis {...axisProps} width={56} tickFormatter={format ? (v: number) => format(v) : undefined} />
          <Tooltip {...tooltipStyle} formatter={format ? (v) => format(Number(v)) : undefined} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null}
          {series.map((s, i) => (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]}
              strokeWidth={2}
              fill={`url(#bo-grad-${s.key})`}
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function BarsChart({
  data,
  xKey,
  series,
  height = 260,
  format,
  ariaLabel,
  stacked = false,
}: {
  data: Record<string, string | number>[];
  xKey: string;
  series: Series[];
  height?: number;
  format?: (n: number) => string;
  ariaLabel: string;
  stacked?: boolean;
}) {
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="rgb(var(--border))" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey={xKey} {...axisProps} />
          <YAxis {...axisProps} width={56} tickFormatter={format ? (v: number) => format(v) : undefined} />
          <Tooltip {...tooltipStyle} cursor={{ fill: 'rgb(var(--surface-sunken))' }} formatter={format ? (v) => format(Number(v)) : undefined} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null}
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} stackId={stacked ? 'a' : undefined} fill={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} radius={stacked ? 0 : [4, 4, 0, 0]} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DonutChart({
  data,
  height = 220,
  format,
  ariaLabel,
}: {
  data: { name: string; value: number; color?: string }[];
  height?: number;
  format?: (n: number) => string;
  ariaLabel: string;
}) {
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Tooltip {...tooltipStyle} formatter={format ? (v) => format(Number(v)) : undefined} />
          <Pie data={data} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="85%" paddingAngle={2} stroke="none" isAnimationActive={false}>
            {data.map((d, i) => (
              <Cell key={d.name} fill={d.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} />
            ))}
          </Pie>
          <Legend wrapperStyle={{ fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
