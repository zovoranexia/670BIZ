'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { DataTable, PageHeader, StatusBadge, useList, useListState, type Column } from '@/components/bo';
import { DateFilter, DebouncedInput, FilterSelect } from './logs-ui';

interface EmailRow {
  id: string;
  toEmail: string;
  fromEmail: string;
  subject: string;
  templateKey: string | null;
  status: 'QUEUED' | 'SENT' | 'FAILED' | 'BOUNCED';
  error: string | null;
  attempts: number;
  queuedAt: string;
  sentAt: string | null;
}

const STATUSES = ['QUEUED', 'SENT', 'FAILED', 'BOUNCED'] as const;

export function EmailLogView() {
  const t = useTranslations('bo.logs');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const ls = useListState({ status: '', templateKey: '', from: '', to: '' }, 25);
  const list = useList<EmailRow>('logs', '/logs/emails', ls.params);
  const f = ls.filters;

  const columns: Column<EmailRow>[] = [
    { key: 'queuedAt', header: t('emails.columns.queued'), cell: (r) => <span className="tabular whitespace-nowrap text-muted-foreground">{formatDateTime(r.queuedAt, locale)}</span> },
    { key: 'to', header: t('emails.columns.to'), cell: (r) => <span className="break-all font-medium">{r.toEmail}</span> },
    {
      key: 'subject',
      header: t('emails.columns.subject'),
      cell: (r) => (
        <div className="min-w-0 max-w-xs">
          <p className="truncate">{r.subject}</p>
          {r.error ? <p className="mt-0.5 break-words text-xs text-danger"><span className="font-semibold">{t('emails.errorLabel')}:</span> {r.error}</p> : null}
        </div>
      ),
    },
    { key: 'template', header: t('emails.columns.template'), hideBelow: 'lg', cell: (r) => <span className="font-mono text-xs text-muted-foreground">{r.templateKey ?? '-'}</span> },
    { key: 'status', header: t('emails.columns.status'), cell: (r) => <StatusBadge status={r.status} label={t(`emails.status.${r.status}` as 'emails.status.SENT')} /> },
    { key: 'attempts', header: t('emails.columns.attempts'), align: 'right', hideBelow: 'sm', cell: (r) => <span className="tabular">{r.attempts}</span> },
    { key: 'sentAt', header: t('emails.columns.sent'), hideBelow: 'md', cell: (r) => <span className="tabular whitespace-nowrap text-muted-foreground">{r.sentAt ? formatDateTime(r.sentAt, locale) : '-'}</span> },
  ];

  return (
    <div>
      <PageHeader title={t('emails.title')} subtitle={t('emails.subtitle')} />
      <DataTable
        caption={t('emails.caption')}
        columns={columns}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('emails.searchPlaceholder')}
        emptyTitle={t('emails.empty')}
        toolbar={
          <>
            <FilterSelect label={t('emails.filters.status')} value={f.status} onChange={(v) => ls.setFilters({ status: v })}>
              <option value="">{t('emails.filters.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{t(`emails.status.${s}` as 'emails.status.SENT')}</option>
              ))}
            </FilterSelect>
            <DebouncedInput value={f.templateKey} onChange={(v) => ls.setFilters({ templateKey: v })} label={t('emails.filters.template')} />
            <DateFilter label={tc('fields.from')} value={f.from} onChange={(v) => ls.setFilters({ from: v })} />
            <DateFilter label={tc('fields.to')} value={f.to} onChange={(v) => ls.setFilters({ to: v })} />
            {f.status || f.templateKey || f.from || f.to ? <Button variant="ghost" size="sm" onClick={() => ls.setFilters({ status: '', templateKey: '', from: '', to: '' })}>{tc('actions.clear')}</Button> : null}
          </>
        }
      />
      <p className="mt-3 text-xs text-muted-foreground">{t('emails.retryNote')}</p>
    </div>
  );
}
