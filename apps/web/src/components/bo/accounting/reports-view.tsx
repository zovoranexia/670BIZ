'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, Printer, TriangleAlert } from 'lucide-react';
import { BarsChart, ErrorState, PageHeader, Skeleton, StatCard, boKey, useCan, useToast } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { FiscalPeriodsPanel } from './fiscal-periods-panel';
import { AccountSelect, ContactPicker, DATE_PRESETS, downloadFile, Money, presetRange, toParams, useAccountingError, useAccounts, useDate, useMoney, useOrgBits, type DatePreset } from './lib';

const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  .acc-print, .acc-print * { visibility: visible !important; }
  .acc-print { position: absolute; left: 0; top: 0; width: 100%; padding: 0; margin: 0; }
  .acc-noprint { display: none !important; }
  .acc-print table { font-size: 11px; }
  .acc-print .overflow-x-auto, .acc-print .overflow-auto { overflow: visible !important; max-height: none !important; }
}`;

type TabKey = 'trial' | 'pnl' | 'balance' | 'cash' | 'ledger' | 'statement' | 'periods';
const TABS: TabKey[] = ['trial', 'pnl', 'balance', 'cash', 'ledger', 'statement', 'periods'];
/** Reports that are a snapshot as of one date (the range's end date). */
const AS_OF: TabKey[] = ['trial', 'balance'];

interface Range {
  from: string;
  to: string;
}

export function ReportsView() {
  const t = useTranslations('bo.accounting.reports');
  const org = useOrgBits();
  const [tab, setTab] = useState<TabKey>('pnl');
  const [preset, setPreset] = useState<DatePreset>('thisMonth');
  const [range, setRange] = useState<Range>(() => presetRange('thisMonth', 1));
  const [touched, setTouched] = useState(false);

  // Once the fiscal-year start month is known, recompute presets that depend on it.
  useEffect(() => {
    if (preset !== 'custom' && !touched) setRange(presetRange(preset, org.fiscalYearStartMonth));
  }, [org.fiscalYearStartMonth, preset, touched]);

  const choose = (p: DatePreset) => {
    setPreset(p);
    setTouched(true);
    if (p !== 'custom') setRange(presetRange(p, org.fiscalYearStartMonth));
  };
  const asOf = AS_OF.includes(tab);
  const valid = range.from <= range.to && /^\d{4}-\d{2}-\d{2}$/.test(range.from) && /^\d{4}-\d{2}-\d{2}$/.test(range.to);

  return (
    <div>
      <style>{PRINT_CSS}</style>
      <div className="acc-noprint">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)}>
        <div className="acc-noprint overflow-x-auto pb-1">
          <TabsList className="min-w-max">
            {TABS.map((k) => (
              <TabsTrigger key={k} value={k}>
                {t(`tabs.${k}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {tab !== 'periods' ? (
          <div className="acc-noprint mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-3">
            <Field id="rp-preset" label={t('preset')}>
              {(a) => (
                <Select {...a} value={preset} onChange={(e) => choose(e.target.value as DatePreset)} className="h-10 w-auto min-w-[10rem]">
                  {DATE_PRESETS.map((p) => (
                    <option key={p} value={p}>
                      {t(`presets.${p}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {!asOf ? (
              <Field id="rp-from" label={t('from')}>
                {(a) => (
                  <Input {...a} type="date" value={range.from} max={range.to} onChange={(e) => (setPreset('custom'), setTouched(true), setRange({ ...range, from: e.target.value }))} className="h-10 w-auto" />
                )}
              </Field>
            ) : null}
            <Field id="rp-to" label={asOf ? t('asOf') : t('to')}>
              {(a) => <Input {...a} type="date" value={range.to} min={asOf ? undefined : range.from} onChange={(e) => (setPreset('custom'), setTouched(true), setRange({ ...range, to: e.target.value }))} className="h-10 w-auto" />}
            </Field>
            {!valid ? <p role="alert" className="pb-2 text-sm text-danger">{t('invalidRange')}</p> : null}
          </div>
        ) : null}

        <TabsContent value="trial">{valid ? <TrialBalance to={range.to} /> : null}</TabsContent>
        <TabsContent value="pnl">{valid ? <ProfitAndLoss {...range} /> : null}</TabsContent>
        <TabsContent value="balance">{valid ? <BalanceSheet to={range.to} /> : null}</TabsContent>
        <TabsContent value="cash">{valid ? <CashFlow {...range} /> : null}</TabsContent>
        <TabsContent value="ledger">{valid ? <GeneralLedger {...range} /> : null}</TabsContent>
        <TabsContent value="statement">{valid ? <Statement {...range} /> : null}</TabsContent>
        <TabsContent value="periods">
          <FiscalPeriodsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ shared pieces
function useReport<T>(name: string, params: Record<string, string>, enabled = true) {
  return useQuery({
    queryKey: boKey('accounting-reports', name, params),
    queryFn: () => api<T>(`/accounting/reports/${name}${toParams(params)}`),
    enabled,
  });
}

function ReportFrame({
  title, period, exportPath, exportName, children, loading, error, onRetry,
}: {
  title: string;
  period: string;
  exportPath?: string;
  exportName?: string;
  children: React.ReactNode;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const t = useTranslations('bo.accounting.reports');
  const tc = useTranslations('bo.common');
  const canExport = useCan('report:export');
  const message = useAccountingError();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (!exportPath || !exportName) return;
    setBusy(true);
    try {
      await downloadFile(exportPath, exportName);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="acc-print mt-4 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold">{title}</h2>
          <p className="text-sm text-muted-foreground">{period}</p>
        </div>
        <div className="acc-noprint flex flex-wrap gap-2">
          {canExport && exportPath ? (
            <Button variant="outline" size="sm" onClick={() => void download()} disabled={busy}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {tc('actions.exportCsv')}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            {tc('actions.print')}
          </Button>
        </div>
      </div>
      <div aria-live="polite" aria-busy={loading}>
        {error ? (
          <ErrorState error={error} onRetry={onRetry} />
        ) : loading ? (
          <div className="space-y-2" aria-label={t('loading')}>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground';
function TableShell({ caption, children, minWidth = '30rem' }: { caption: string; children: React.ReactNode; minWidth?: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
      <table className="w-full border-collapse text-sm" style={{ minWidth }}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
function Balanced({ ok }: { ok: boolean }) {
  const t = useTranslations('bo.accounting.reports');
  return ok ? (
    <Badge tone="success">
      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
      {t('balanced')}
    </Badge>
  ) : (
    <Badge tone="danger">
      <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
      {t('notBalanced')}
    </Badge>
  );
}
const useRangeLabel = () => {
  const t = useTranslations('bo.accounting.reports');
  const fmt = useDate();
  return (from: string, to: string) => t('periodLabel', { from: fmt(from), to: fmt(to) });
};
const useAsOfLabel = () => {
  const t = useTranslations('bo.accounting.reports');
  const fmt = useDate();
  return (to: string) => t('asOfLabel', { date: fmt(to) });
};

// ------------------------------------------------------------------------------------------ trial balance
interface TB {
  asOf: string;
  lines: { accountId: string; code: string; name: string; type: string; debit: string; credit: string }[];
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}
function TrialBalance({ to }: { to: string }) {
  const t = useTranslations('bo.accounting.reports');
  const ta = useTranslations('bo.accounting');
  const label = useAsOfLabel();
  const q = useReport<TB>('trial-balance', { asOf: to });
  const d = q.data;
  return (
    <ReportFrame title={t('tabs.trial')} period={label(to)} exportPath={`/accounting/reports/trial-balance${toParams({ asOf: to, format: 'csv' })}`} exportName={`trial-balance-${to}.csv`} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {d ? (
        <>
          <div className="mb-3"><Balanced ok={d.balanced} /></div>
          <TableShell caption={t('tabs.trial')}>
            <thead className="bg-surface-sunken">
              <tr>
                <th scope="col" className={`${th} text-left`}>{ta('accounts.code')}</th>
                <th scope="col" className={`${th} text-left`}>{ta('reports.account')}</th>
                <th scope="col" className={`${th} hidden text-left sm:table-cell`}>{ta('common.type')}</th>
                <th scope="col" className={`${th} text-right`}>{ta('journal.debit')}</th>
                <th scope="col" className={`${th} text-right`}>{ta('journal.credit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {d.lines.length === 0 ? (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">{t('noData')}</td></tr>
              ) : (
                d.lines.map((l) => (
                  <tr key={l.accountId}>
                    <td className="px-3 py-1.5 font-mono text-xs">{l.code}</td>
                    <td className="px-3 py-1.5">{l.name}</td>
                    <td className="hidden px-3 py-1.5 text-muted-foreground sm:table-cell">{ta(`types.${l.type as 'ASSET'}`)}</td>
                    <td className="px-3 py-1.5 text-right">{Number(l.debit) ? <Money value={l.debit} /> : ''}</td>
                    <td className="px-3 py-1.5 text-right">{Number(l.credit) ? <Money value={l.credit} /> : ''}</td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot className="border-t border-border-strong font-semibold">
              <tr>
                <td className="px-3 py-2" colSpan={3}>{ta('common.total')}</td>
                <td className="px-3 py-2 text-right"><Money value={d.totalDebit} /></td>
                <td className="px-3 py-2 text-right"><Money value={d.totalCredit} /></td>
              </tr>
            </tfoot>
          </TableShell>
        </>
      ) : null}
    </ReportFrame>
  );
}

// ------------------------------------------------------------------------------------------ profit & loss
interface PnlSection {
  lines: { accountId: string; code: string; name: string; amount: string }[];
  total: string;
}
interface Pnl {
  from: string;
  to: string;
  revenue: PnlSection;
  expenses: PnlSection;
  grossProfit: string;
  netIncome: string;
}
function SectionRows({ title, section }: { title: string; section: PnlSection }) {
  const t = useTranslations('bo.accounting.reports');
  return (
    <>
      <tr className="bg-surface-sunken/60">
        <th scope="colgroup" colSpan={3} className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</th>
      </tr>
      {section.lines.length === 0 ? (
        <tr><td colSpan={3} className="px-3 py-2 text-muted-foreground">{t('noData')}</td></tr>
      ) : (
        section.lines.map((l) => (
          <tr key={l.accountId}>
            <td className="w-24 px-3 py-1.5 font-mono text-xs">{l.code}</td>
            <td className="px-3 py-1.5">{l.name}</td>
            <td className="px-3 py-1.5 text-right"><Money value={l.amount} /></td>
          </tr>
        ))
      )}
      <tr className="border-t border-border-strong font-semibold">
        <td className="px-3 py-2" colSpan={2}>{t('totalOf', { name: title })}</td>
        <td className="px-3 py-2 text-right"><Money value={section.total} /></td>
      </tr>
    </>
  );
}
function ProfitAndLoss({ from, to }: Range) {
  const t = useTranslations('bo.accounting.reports');
  const label = useRangeLabel();
  const money = useMoney();
  const q = useReport<Pnl>('profit-and-loss', { from, to });
  const d = q.data;
  const chart = d
    ? [
        { name: t('revenue'), value: Number(d.revenue.total) },
        { name: t('expenses'), value: Number(d.expenses.total) },
        { name: t('netIncome'), value: Number(d.netIncome) },
      ]
    : [];
  return (
    <ReportFrame title={t('tabs.pnl')} period={label(from, to)} exportPath={`/accounting/reports/profit-and-loss${toParams({ from, to, format: 'csv' })}`} exportName={`profit-and-loss-${from}_${to}.csv`} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {d ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label={t('revenue')} value={money(d.revenue.total)} />
            <StatCard label={t('expenses')} value={money(d.expenses.total)} />
            <StatCard label={t('netIncome')} value={money(d.netIncome)} tone={Number(d.netIncome) < 0 ? 'danger' : 'success'} hint={`${t('grossProfit')}: ${money(d.grossProfit)}`} />
          </div>
          <div className="acc-noprint rounded-xl border border-border bg-surface p-4 shadow-sm">
            <BarsChart data={chart} xKey="name" series={[{ key: 'value', label: t('amount') }]} format={(n) => money(n)} ariaLabel={t('pnlChartLabel', { revenue: money(d.revenue.total), expenses: money(d.expenses.total), net: money(d.netIncome) })} height={240} />
          </div>
          <TableShell caption={t('tabs.pnl')}>
            <tbody>
              <SectionRows title={t('revenue')} section={d.revenue} />
              <SectionRows title={t('expenses')} section={d.expenses} />
            </tbody>
            <tfoot className="border-t-2 border-border-strong text-base font-bold">
              <tr>
                <td className="px-3 py-2.5" colSpan={2}>{t('netIncome')}</td>
                <td className="px-3 py-2.5 text-right"><Money value={d.netIncome} /></td>
              </tr>
            </tfoot>
          </TableShell>
        </div>
      ) : null}
    </ReportFrame>
  );
}

// ------------------------------------------------------------------------------------------ balance sheet
interface BsSection {
  lines: { accountId: string; code: string; name: string; amount: string }[];
  total: string;
}
interface Bs {
  asOf: string;
  assets: BsSection;
  liabilities: BsSection;
  equity: BsSection & { currentEarnings: string; totalWithEarnings: string };
  totalAssets: string;
  totalLiabilitiesAndEquity: string;
  balanced: boolean;
}
function BalanceSheet({ to }: { to: string }) {
  const t = useTranslations('bo.accounting.reports');
  const label = useAsOfLabel();
  const q = useReport<Bs>('balance-sheet', { asOf: to });
  const d = q.data;
  return (
    <ReportFrame title={t('tabs.balance')} period={label(to)} exportPath={`/accounting/reports/balance-sheet${toParams({ asOf: to, format: 'csv' })}`} exportName={`balance-sheet-${to}.csv`} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {d ? (
        <div className="space-y-3">
          <Balanced ok={d.balanced} />
          <TableShell caption={t('tabs.balance')}>
            <tbody>
              <SectionRows title={t('assets')} section={d.assets} />
              <SectionRows title={t('liabilities')} section={d.liabilities} />
              <tr className="bg-surface-sunken/60">
                <th scope="colgroup" colSpan={3} className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('equity')}</th>
              </tr>
              {d.equity.lines.map((l) => (
                <tr key={l.accountId}>
                  <td className="w-24 px-3 py-1.5 font-mono text-xs">{l.code}</td>
                  <td className="px-3 py-1.5">{l.name}</td>
                  <td className="px-3 py-1.5 text-right"><Money value={l.amount} /></td>
                </tr>
              ))}
              <tr>
                <td className="px-3 py-1.5" colSpan={2}>{t('currentEarnings')}</td>
                <td className="px-3 py-1.5 text-right"><Money value={d.equity.currentEarnings} /></td>
              </tr>
              <tr className="border-t border-border-strong font-semibold">
                <td className="px-3 py-2" colSpan={2}>{t('totalOf', { name: t('equity') })}</td>
                <td className="px-3 py-2 text-right"><Money value={d.equity.totalWithEarnings} /></td>
              </tr>
            </tbody>
            <tfoot className="border-t-2 border-border-strong font-bold">
              <tr>
                <td className="px-3 py-2" colSpan={2}>{t('totalAssets')}</td>
                <td className="px-3 py-2 text-right"><Money value={d.totalAssets} /></td>
              </tr>
              <tr>
                <td className="px-3 py-2" colSpan={2}>{t('totalLiabEquity')}</td>
                <td className="px-3 py-2 text-right"><Money value={d.totalLiabilitiesAndEquity} /></td>
              </tr>
            </tfoot>
          </TableShell>
        </div>
      ) : null}
    </ReportFrame>
  );
}

// ------------------------------------------------------------------------------------------ cash flow
interface Cf {
  openingBalance: string;
  inflows: { source: string; amount: string }[];
  outflows: { source: string; amount: string }[];
  totalInflows?: string;
  totalOutflows?: string;
  netChange: string;
  closingBalance: string;
}
function CashFlow({ from, to }: Range) {
  const t = useTranslations('bo.accounting.reports');
  const ts = useTranslations('bo.accounting.sources');
  const label = useRangeLabel();
  const q = useReport<Cf>('cash-flow', { from, to });
  const d = q.data;
  const rows = (title: string, list: Cf['inflows'], total: string | undefined) => (
    <>
      <tr className="bg-surface-sunken/60">
        <th scope="colgroup" colSpan={2} className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</th>
      </tr>
      {list.length === 0 ? (
        <tr><td colSpan={2} className="px-3 py-2 text-muted-foreground">{t('noData')}</td></tr>
      ) : (
        list.map((m) => (
          <tr key={m.source}>
            <td className="px-3 py-1.5">{ts(m.source as 'MANUAL')}</td>
            <td className="px-3 py-1.5 text-right"><Money value={m.amount} /></td>
          </tr>
        ))
      )}
      <tr className="border-t border-border-strong font-semibold">
        <td className="px-3 py-2">{t('totalOf', { name: title })}</td>
        <td className="px-3 py-2 text-right"><Money value={total ?? '0'} /></td>
      </tr>
    </>
  );
  return (
    <ReportFrame title={t('tabs.cash')} period={label(from, to)} exportPath={`/accounting/reports/cash-flow${toParams({ from, to, format: 'csv' })}`} exportName={`cash-flow-${from}_${to}.csv`} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {d ? (
        <TableShell caption={t('tabs.cash')} minWidth="22rem">
          <tbody>
            <tr className="font-semibold">
              <td className="px-3 py-2">{t('openingCash')}</td>
              <td className="px-3 py-2 text-right"><Money value={d.openingBalance} /></td>
            </tr>
            {rows(t('inflows'), d.inflows, d.totalInflows)}
            {rows(t('outflows'), d.outflows, d.totalOutflows)}
          </tbody>
          <tfoot className="border-t-2 border-border-strong font-bold">
            <tr>
              <td className="px-3 py-2">{t('netChange')}</td>
              <td className="px-3 py-2 text-right"><Money value={d.netChange} /></td>
            </tr>
            <tr>
              <td className="px-3 py-2">{t('closingCash')}</td>
              <td className="px-3 py-2 text-right"><Money value={d.closingBalance} /></td>
            </tr>
          </tfoot>
        </TableShell>
      ) : null}
    </ReportFrame>
  );
}

// ------------------------------------------------------------------------------------------ general ledger + statements
interface LedgerLine {
  entryId?: string;
  entryNumber: string;
  date: string;
  memo: string | null;
  source: string;
  description?: string | null;
  debit: string;
  credit: string;
  balance: string;
}
interface Gl {
  account: { id: string; code: string; name: string };
  openingBalance: string;
  lines: LedgerLine[];
  closingBalance: string;
}
function LedgerTable({ opening, closing, lines, caption }: { opening: string; closing: string; lines: LedgerLine[]; caption: string }) {
  const t = useTranslations('bo.accounting.reports');
  const tj = useTranslations('bo.accounting.journal');
  const ts = useTranslations('bo.accounting.sources');
  const tc = useTranslations('bo.common');
  const fmt = useDate();
  return (
    <TableShell caption={caption} minWidth="40rem">
      <thead className="bg-surface-sunken">
        <tr>
          <th scope="col" className={`${th} text-left`}>{tc('fields.date')}</th>
          <th scope="col" className={`${th} text-left`}>{tj('number')}</th>
          <th scope="col" className={`${th} hidden text-left sm:table-cell`}>{tj('source')}</th>
          <th scope="col" className={`${th} text-left`}>{tc('fields.description')}</th>
          <th scope="col" className={`${th} text-right`}>{tj('debit')}</th>
          <th scope="col" className={`${th} text-right`}>{tj('credit')}</th>
          <th scope="col" className={`${th} text-right`}>{tc('fields.balance')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        <tr className="font-semibold">
          <td className="px-3 py-1.5" colSpan={6}>{t('openingBalance')}</td>
          <td className="px-3 py-1.5 text-right"><Money value={opening} /></td>
        </tr>
        {lines.length === 0 ? (
          <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">{t('noData')}</td></tr>
        ) : (
          lines.map((l, i) => (
            <tr key={`${l.entryNumber}-${i}`}>
              <td className="tabular px-3 py-1.5">{fmt(l.date)}</td>
              <td className="px-3 py-1.5">{l.entryId ? <Link className="font-semibold text-brand-primary hover:underline" href={`/app/accounting/journal/${l.entryId}`}>{l.entryNumber}</Link> : l.entryNumber}</td>
              <td className="hidden px-3 py-1.5 sm:table-cell">{ts(l.source as 'MANUAL')}</td>
              <td className="px-3 py-1.5 text-muted-foreground">{l.description ?? l.memo ?? ''}</td>
              <td className="px-3 py-1.5 text-right">{Number(l.debit) ? <Money value={l.debit} /> : ''}</td>
              <td className="px-3 py-1.5 text-right">{Number(l.credit) ? <Money value={l.credit} /> : ''}</td>
              <td className="px-3 py-1.5 text-right"><Money value={l.balance} /></td>
            </tr>
          ))
        )}
      </tbody>
      <tfoot className="border-t-2 border-border-strong font-bold">
        <tr>
          <td className="px-3 py-2" colSpan={6}>{t('closingBalance')}</td>
          <td className="px-3 py-2 text-right"><Money value={closing} /></td>
        </tr>
      </tfoot>
    </TableShell>
  );
}

function GeneralLedger({ from, to }: Range) {
  const t = useTranslations('bo.accounting.reports');
  const label = useRangeLabel();
  const accounts = useAccounts();
  const [accountId, setAccountId] = useState('');
  const q = useReport<Gl>('general-ledger', { accountId, from, to }, !!accountId);
  return (
    <div className="mt-4 space-y-3">
      <div className="acc-noprint max-w-md">
        <Field id="gl-account" label={t('account')}>
          {(a) => <AccountSelect id={a.id} accounts={accounts.data} value={accountId} onChange={setAccountId} placeholder={t('pickAccount')} />}
        </Field>
      </div>
      {!accountId ? (
        <p className="rounded-xl border border-dashed border-border-strong p-8 text-center text-sm text-muted-foreground">{t('pickAccountHint')}</p>
      ) : (
        <ReportFrame
          title={q.data ? `${q.data.account.code} ${q.data.account.name}` : t('tabs.ledger')}
          period={label(from, to)}
          exportPath={`/accounting/reports/general-ledger${toParams({ accountId, from, to, format: 'csv' })}`}
          exportName={`general-ledger-${from}_${to}.csv`}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => void q.refetch()}
        >
          {q.data ? <LedgerTable caption={t('tabs.ledger')} opening={q.data.openingBalance} closing={q.data.closingBalance} lines={q.data.lines} /> : null}
        </ReportFrame>
      )}
    </div>
  );
}

interface Stmt {
  contact: { id: string; name: string };
  openingBalance: string;
  lines: LedgerLine[];
  closingBalance: string;
}
function Statement({ from, to }: Range) {
  const t = useTranslations('bo.accounting.reports');
  const label = useRangeLabel();
  const [contact, setContact] = useState<{ id: string; name: string } | null>(null);
  const q = useReport<Stmt>('statement', { contactId: contact?.id ?? '', from, to }, !!contact);
  return (
    <div className="mt-4 space-y-3">
      <div className="acc-noprint max-w-md">
        <ContactPicker id="st-contact" label={t('contact')} value={contact} onChange={setContact} />
      </div>
      {!contact ? (
        <p className="rounded-xl border border-dashed border-border-strong p-8 text-center text-sm text-muted-foreground">{t('pickContactHint')}</p>
      ) : (
        <ReportFrame
          title={t('statementOf', { name: contact.name })}
          period={label(from, to)}
          exportPath={`/accounting/reports/statement${toParams({ contactId: contact.id, from, to, format: 'csv' })}`}
          exportName={`statement-${contact.id}.csv`}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => void q.refetch()}
        >
          {q.data ? <LedgerTable caption={t('tabs.statement')} opening={q.data.openingBalance} closing={q.data.closingBalance} lines={q.data.lines} /> : null}
        </ReportFrame>
      )}
    </div>
  );
}

