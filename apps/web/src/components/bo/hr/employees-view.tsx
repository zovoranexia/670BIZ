'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { DataTable, EmptyState, ErrorState, PageHeader, RowLink, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useList, useListState, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { EMPLOYEE_STATUSES, EmployeeFormSheet, type Employee } from './employee-form';
import { ConfigFormSheet, nz, str, toOptions, useDepartments, useEmployeeOptions, type Department, type FieldDef, type FormValues } from './hr-shared';

export function EmployeesView() {
  const t = useTranslations('bo.hr');
  return (
    <div>
      <PageHeader title={t('employees.title')} subtitle={t('employees.subtitle')} />
      <Tabs defaultValue="employees">
        <TabsList aria-label={t('employees.title')}>
          <TabsTrigger value="employees">{t('tabs.employees')}</TabsTrigger>
          <TabsTrigger value="departments">{t('tabs.departments')}</TabsTrigger>
        </TabsList>
        <TabsContent value="employees">
          <EmployeesTable />
        </TabsContent>
        <TabsContent value="departments">
          <DepartmentsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function EmployeesTable() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const canCreate = useCan('employee:create');
  const ls = useListState({ status: '', departmentId: '' });
  const list = useList<Employee>('hr-employees', '/hr/employees', ls.params);
  const departments = useDepartments();
  const [open, setOpen] = useState(false);

  const cols: Column<Employee>[] = [
    { key: 'name', header: t('f.name'), cell: (e) => <RowLink href={`/app/hr/employees/${e.id}`}>{e.name}</RowLink> },
    { key: 'employeeNo', header: t('f.employeeNo'), cell: (e) => <span className="tabular text-muted-foreground">{e.employeeNo}</span>, hideBelow: 'sm' },
    { key: 'jobTitle', header: t('f.jobTitle'), cell: (e) => e.jobTitle ?? '-', hideBelow: 'md' },
    { key: 'department', header: t('f.department'), cell: (e) => e.department?.name ?? '-', hideBelow: 'md' },
    { key: 'manager', header: t('f.manager'), cell: (e) => e.manager?.name ?? '-', hideBelow: 'lg' },
    { key: 'status', header: t('f.status'), cell: (e) => <StatusBadge status={e.status} label={t(`status.${e.status as 'ACTIVE'}`)} /> },
  ];

  return (
    <>
      <DataTable
        caption={t('employees.title')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(e) => e.id}
        rowHref={(e) => `/app/hr/employees/${e.id}`}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        searchPlaceholder={t('employees.search')}
        emptyTitle={t('employees.empty')}
        emptyBody={t('employees.emptyBody')}
        toolbar={
          <>
            <Select aria-label={t('f.status')} className="h-9 w-40" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('filters.allStatuses')}</option>
              {EMPLOYEE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </Select>
            <Select aria-label={t('f.department')} className="h-9 w-48" value={String(ls.filters.departmentId)} onChange={(e) => ls.setFilters({ departmentId: e.target.value })}>
              <option value="">{t('filters.allDepartments')}</option>
              {toOptions(departments.data).map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </Select>
            {canCreate ? (
              <Button size="sm" className="ml-auto" onClick={() => setOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('employees.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <EmployeeFormSheet open={open} onOpenChange={setOpen} />
      <span className="sr-only" aria-live="polite">
        {list.isFetching ? tc('table.loading') : ''}
      </span>
    </>
  );
}

function DepartmentsPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const canEdit = useCan('employee:update');
  const canDelete = useCan('employee:delete');
  const confirm = useConfirm();
  const q = useDepartments();
  const people = useEmployeeOptions();
  const [editing, setEditing] = useState<Department | 'new' | null>(null);

  const remove = useApiMutation<string>({ resource: ['hr-departments', 'hr-employees'], successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/departments/${id}`, { method: 'DELETE' }) });
  const save = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-departments', 'hr-employees'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id, body }) => (id ? api(`/hr/departments/${id}`, { method: 'PATCH', body }) : api('/hr/departments', { method: 'POST', body })),
  });

  const fields = useMemo<FieldDef[]>(
    () => [
      { name: 'name', label: t('f.name'), required: true, maxLength: 120 },
      { name: 'code', label: t('f.code'), maxLength: 20 },
      { name: 'parentId', label: t('departments.parent'), type: 'select', options: toOptions(q.data?.filter((d) => editing === 'new' || d.id !== editing?.id)), emptyLabel: t('departments.topLevel') },
      { name: 'headEmployeeId', label: t('departments.head'), type: 'select', options: (people.data ?? []).map((p) => ({ value: p.id, label: p.name })), emptyLabel: tc('fields.none') },
    ],
    [t, tc, q.data, people.data, editing],
  );
  const current = editing && editing !== 'new' ? editing : null;
  const initial: FormValues = { name: current?.name ?? '', code: current?.code ?? '', parentId: current?.parentId ?? '', headEmployeeId: current?.headEmployeeId ?? '' };

  const onDelete = async (d: Department) => {
    if (await confirm({ danger: true, body: t('departments.deleteBody', { name: d.name }) })) remove.mutate(d.id);
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('departments.new')}
          </Button>
        </div>
      ) : null}
      {!q.data ? (
        <Skeleton className="h-40 w-full" />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('departments.empty')}>{t('departments.emptyBody')}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
          <table className="w-full min-w-[32rem] border-collapse text-sm">
            <caption className="sr-only">{t('tabs.departments')}</caption>
            <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold">{t('f.name')}</th>
                <th scope="col" className="hidden px-3 py-2.5 text-left font-semibold sm:table-cell">{t('departments.parent')}</th>
                <th scope="col" className="hidden px-3 py-2.5 text-left font-semibold md:table-cell">{t('departments.head')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('departments.employees')}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  <span className="sr-only">{tc('actions.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {q.data.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-2.5 font-semibold">
                    {d.name}
                    {d.code ? <span className="ml-2 text-xs font-normal text-muted-foreground">{d.code}</span> : null}
                  </td>
                  <td className="hidden px-3 py-2.5 sm:table-cell">{d.parentName ?? '-'}</td>
                  <td className="hidden px-3 py-2.5 md:table-cell">{d.headName ?? '-'}</td>
                  <td className="tabular px-3 py-2.5 text-right">{d.employeeCount}</td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="flex justify-end gap-1">
                      {canEdit ? (
                        <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${d.name}`} onClick={() => setEditing(d)}>
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      ) : null}
                      {canDelete ? (
                        <Button variant="ghost" size="icon" aria-label={`${tc('actions.delete')}: ${d.name}`} onClick={() => void onDelete(d)}>
                          <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfigFormSheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        formId="department-form"
        title={current ? t('departments.edit') : t('departments.new')}
        fields={fields}
        initial={initial}
        onSubmit={(v) => save.mutateAsync({ id: current?.id, body: { name: str(v.name).trim(), code: nz(v.code), parentId: nz(v.parentId), headEmployeeId: nz(v.headEmployeeId) } })}
      />
    </div>
  );
}
