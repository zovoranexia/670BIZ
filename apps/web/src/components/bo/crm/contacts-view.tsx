'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Plus, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { DataTable, PageHeader, RowLink, StatusBadge, toQuery, useCan, useErrorMessage, useList, useListState, useToast, type Column } from '@/components/bo';
import { ContactFormSheet } from './contact-form';
import { ContactImportSheet } from './contact-import';
import { downloadText, useGroups, useOwners, type Contact } from './crm-shared';

type Kind = 'all' | 'customer' | 'supplier';

export function ContactsView() {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const toast = useToast();
  const message = useErrorMessage();
  const canCreate = useCan('contact:create');
  const canExport = useCan('contact:export');
  const canSuppliers = useCan('supplier:read');
  const groups = useGroups();
  const owners = useOwners('contact');
  const ownerName = useMemo(() => new Map(owners.map((o) => [o.id, o.name])), [owners]);

  const [kind, setKind] = useState<Kind>('all');
  const ls = useListState({ status: '', groupId: '', ownerId: '', tag: '', marketingOptOut: '' });
  const [tagInput, setTagInput] = useState('');
  const params = useMemo(
    () => ({ ...ls.params, ...(kind === 'customer' ? { isCustomer: 'true' } : kind === 'supplier' ? { isSupplier: 'true' } : {}) }),
    [ls.params, kind],
  );
  const list = useList<Contact>('contacts', '/crm/contacts', params);

  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const filters: Record<string, string | number | undefined> = { ...params, page: undefined, pageSize: undefined };
      const csv = await api<string>(`/crm/contacts/export${toQuery(filters)}`);
      downloadText(`contacts-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setExporting(false);
    }
  };

  const cols: Column<Contact>[] = [
    {
      key: 'name',
      header: t('columns.name'),
      cell: (c) => (
        <div className="min-w-0">
          <RowLink href={`/app/crm/contacts/${c.id}`}>{c.name}</RowLink>
          {c.email ? <div className="truncate text-xs text-muted-foreground">{c.email}</div> : null}
        </div>
      ),
    },
    {
      key: 'type',
      header: t('columns.kind'),
      hideBelow: 'sm',
      cell: (c) => (
        <div className="flex flex-wrap gap-1">
          <Badge tone="neutral">{t(`type.${c.type}`)}</Badge>
          {c.isCustomer ? <Badge tone="brand">{t('fields.customer')}</Badge> : null}
          {c.isSupplier ? <Badge tone="accent">{t('fields.supplier')}</Badge> : null}
        </div>
      ),
    },
    { key: 'phone', header: tc('fields.phone'), hideBelow: 'md', cell: (c) => c.mobile ?? c.phone ?? '' },
    { key: 'group', header: t('columns.group'), hideBelow: 'lg', cell: (c) => c.customerGroup?.name ?? '' },
    { key: 'owner', header: t('columns.owner'), hideBelow: 'lg', cell: (c) => (c.ownerId ? (ownerName.get(c.ownerId) ?? '') : '') },
    {
      key: 'tags',
      header: t('columns.tags'),
      hideBelow: 'lg',
      cell: (c) => (
        <div className="flex flex-wrap gap-1">
          {c.tags.slice(0, 3).map((tag) => (
            <Badge key={tag} tone="neutral">
              {tag}
            </Badge>
          ))}
          {c.tags.length > 3 ? <span className="text-xs text-muted-foreground">+{c.tags.length - 3}</span> : null}
        </div>
      ),
    },
    {
      key: 'status',
      header: tc('fields.status'),
      cell: (c) => (
        <div className="flex flex-wrap items-center gap-1">
          <StatusBadge status={c.status} label={t(`status.${c.status}`)} />
          {c.marketingOptOut ? <Badge tone="warning">{t('badges.optOut')}</Badge> : null}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('contacts.title')}
        subtitle={t('contacts.subtitle')}
        actions={
          <>
            {canExport ? (
              <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting}>
                <Download className="h-4 w-4" aria-hidden="true" />
                {tc('actions.exportCsv')}
              </Button>
            ) : null}
            {canCreate ? (
              <>
                <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {t('import.open')}
                </Button>
                <Button size="sm" onClick={() => setFormOpen(true)}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('contacts.new')}
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <Tabs
        value={kind}
        onValueChange={(v) => {
          setKind(v as Kind);
          ls.setPage(1);
        }}
        className="mb-3"
      >
        <TabsList aria-label={t('contacts.tabsLabel')}>
          <TabsTrigger value="all">{tc('fields.all')}</TabsTrigger>
          <TabsTrigger value="customer">{t('contacts.customers')}</TabsTrigger>
          {canSuppliers ? <TabsTrigger value="supplier">{t('contacts.suppliers')}</TabsTrigger> : null}
        </TabsList>
      </Tabs>

      <DataTable
        caption={t('contacts.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(c) => c.id}
        rowHref={(c) => `/app/crm/contacts/${c.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('contacts.searchPlaceholder')}
        emptyTitle={t('contacts.empty')}
        emptyBody={t('contacts.emptyBody')}
        emptyAction={
          canCreate ? (
            <Button size="sm" onClick={() => setFormOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('contacts.new')}
            </Button>
          ) : undefined
        }
        toolbar={
          <>
            <Select aria-label={tc('fields.status')} value={ls.filters.status} onChange={(e) => ls.setFilters({ status: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('filters.anyStatus')}</option>
              {(['ACTIVE', 'INACTIVE', 'BLOCKED'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            {groups.length ? (
              <Select aria-label={t('columns.group')} value={ls.filters.groupId} onChange={(e) => ls.setFilters({ groupId: e.target.value })} className="h-9 w-auto min-w-32">
                <option value="">{t('filters.anyGroup')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            ) : null}
            {owners.length ? (
              <Select aria-label={t('columns.owner')} value={ls.filters.ownerId} onChange={(e) => ls.setFilters({ ownerId: e.target.value })} className="h-9 w-auto min-w-32">
                <option value="">{t('filters.anyOwner')}</option>
                {owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <Input
              aria-label={t('filters.tag')}
              placeholder={t('filters.tag')}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onBlur={() => ls.setFilters({ tag: tagInput.trim() })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') ls.setFilters({ tag: tagInput.trim() });
              }}
              className="h-9 w-32"
            />
            <Select aria-label={t('filters.marketing')} value={ls.filters.marketingOptOut} onChange={(e) => ls.setFilters({ marketingOptOut: e.target.value })} className="h-9 w-auto min-w-32">
              <option value="">{t('filters.anyMarketing')}</option>
              <option value="false">{t('filters.subscribed')}</option>
              <option value="true">{t('filters.optedOut')}</option>
            </Select>
          </>
        }
      />

      <ContactFormSheet open={formOpen} onOpenChange={setFormOpen} defaultKind={kind === 'supplier' ? 'supplier' : 'customer'} onSaved={(c) => router.push(`/app/crm/contacts/${c.id}`)} />
      <ContactImportSheet open={importOpen} onOpenChange={setImportOpen} />
    </div>
  );
}
