'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useApiMutation, useCan, useResource } from '@/components/bo';
import { api } from '@/lib/http';
import { ConfigFormSheet, nz, str, toOptions, useDepartments, useEmployeeOptions, ymd, type FieldDef, type FormValues } from './hr-shared';

export interface Employee {
  id: string;
  employeeNo: string;
  userId: string | null;
  user: { id: string; email: string; name: string } | null;
  firstName: string;
  lastName: string;
  name: string;
  email: string | null;
  phone: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  addressLine1: string | null;
  city: string | null;
  country: string | null;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  jobTitle: string | null;
  managerId: string | null;
  manager: { id: string; name: string } | null;
  employmentType: string;
  status: string;
  hireDate: string;
  probationEndDate: string | null;
  terminationDate: string | null;
  emergencyContact: { name?: string; phone?: string; relationship?: string | null } | null;
  compensationVisible: boolean;
  payFrequency: string;
  currencyCode: string;
  baseSalary: string | null;
  bankName: string | null;
  bankAccountNumber: string | null;
  nationalId: string | null;
  taxId: string | null;
  socialSecurityNo: string | null;
  reports?: { id: string; employeeNo: string; name: string; jobTitle: string | null; status: string }[];
}

export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const;
export const EMPLOYEE_STATUSES = ['ACTIVE', 'PROBATION', 'ON_LEAVE', 'RESIGNED', 'TERMINATED'] as const;
export const PAY_FREQUENCIES = ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const;

export function EmployeeFormSheet({ open, onOpenChange, employee, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; employee?: Employee | null; onSaved?: (e: Employee) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const editing = !!employee;
  const canCompCreate = useCan('employee:read_compensation');
  const showComp = editing ? employee!.compensationVisible : canCompCreate;
  const departments = useDepartments();
  const people = useEmployeeOptions();
  const canLink = useCan('employee:update');
  const users = useResource<{ id: string; name: string; email: string }[]>('hr-linkable', canLink && open ? '/hr/employee-users' : null);

  const fields = useMemo<FieldDef[]>(() => {
    const list: FieldDef[] = [
      { name: 'firstName', label: t('f.firstName'), required: true, maxLength: 100 },
      { name: 'lastName', label: t('f.lastName'), required: true, maxLength: 100 },
      { name: 'email', label: t('f.email'), type: 'email' },
      { name: 'phone', label: t('f.phone') },
      { name: 'dateOfBirth', label: t('f.dateOfBirth'), type: 'date' },
      { name: 'gender', label: t('f.gender') },
      { name: 'departmentId', label: t('f.department'), type: 'select', options: toOptions(departments.data), emptyLabel: tc('fields.none') },
      { name: 'jobTitle', label: t('f.jobTitle') },
      { name: 'managerId', label: t('f.manager'), type: 'select', options: (people.data ?? []).filter((p) => p.id !== employee?.id).map((p) => ({ value: p.id, label: `${p.name} (${p.employeeNo})` })), emptyLabel: tc('fields.none') },
      { name: 'employmentType', label: t('f.employmentType'), type: 'select', required: true, options: EMPLOYMENT_TYPES.map((v) => ({ value: v, label: t(`employmentType.${v}`) })) },
      { name: 'status', label: t('f.status'), type: 'select', required: true, options: EMPLOYEE_STATUSES.map((v) => ({ value: v, label: t(`status.${v}`) })) },
      { name: 'hireDate', label: t('f.hireDate'), type: 'date', required: true },
      { name: 'probationEndDate', label: t('f.probationEnd'), type: 'date' },
      { name: 'terminationDate', label: t('f.terminationDate'), type: 'date', hint: t('form.terminationHint') },
      { name: 'addressLine1', label: t('f.address'), wide: true },
      { name: 'city', label: t('f.city') },
      { name: 'country', label: t('f.country'), maxLength: 2, hint: t('form.countryHint') },
      { name: 'emergencyName', label: t('f.emergencyName') },
      { name: 'emergencyPhone', label: t('f.emergencyPhone') },
      { name: 'emergencyRelationship', label: t('f.emergencyRelationship') },
    ];
    if (canLink) list.splice(2, 0, { name: 'userId', label: t('f.loginAccount'), type: 'select', emptyLabel: t('form.noLogin'), hint: t('form.loginHint'), options: [...(employee?.user ? [{ value: employee.user.id, label: `${employee.user.name} (${employee.user.email})` }] : []), ...(users.data ?? []).filter((u) => u.id !== employee?.userId).map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))] });
    if (showComp) {
      list.push(
        { name: 'baseSalary', label: t('f.baseSalary'), type: 'money', hint: t('form.salaryHint') },
        { name: 'payFrequency', label: t('f.payFrequency'), type: 'select', required: true, options: PAY_FREQUENCIES.map((v) => ({ value: v, label: t(`payFrequency.${v}`) })) },
        { name: 'currencyCode', label: t('f.currency'), maxLength: 3 },
        { name: 'bankName', label: t('f.bankName') },
        { name: 'bankAccountNumber', label: t('f.bankAccount') },
        { name: 'nationalId', label: t('f.nationalId') },
        { name: 'taxId', label: t('f.taxId') },
        { name: 'socialSecurityNo', label: t('f.socialSecurity') },
      );
    }
    return list;
  }, [t, tc, departments.data, people.data, users.data, employee, canLink, showComp]);

  const initial = useMemo<FormValues>(() => {
    const e = employee;
    return {
      firstName: e?.firstName ?? '',
      lastName: e?.lastName ?? '',
      email: e?.email ?? '',
      phone: e?.phone ?? '',
      dateOfBirth: ymd(e?.dateOfBirth),
      gender: e?.gender ?? '',
      userId: e?.userId ?? '',
      departmentId: e?.departmentId ?? '',
      jobTitle: e?.jobTitle ?? '',
      managerId: e?.managerId ?? '',
      employmentType: e?.employmentType ?? 'FULL_TIME',
      status: e?.status ?? 'ACTIVE',
      hireDate: ymd(e?.hireDate),
      probationEndDate: ymd(e?.probationEndDate),
      terminationDate: ymd(e?.terminationDate),
      addressLine1: e?.addressLine1 ?? '',
      city: e?.city ?? '',
      country: e?.country ?? 'TL',
      emergencyName: e?.emergencyContact?.name ?? '',
      emergencyPhone: e?.emergencyContact?.phone ?? '',
      emergencyRelationship: e?.emergencyContact?.relationship ?? '',
      baseSalary: e?.baseSalary && e.compensationVisible ? e.baseSalary.replace(/\.?0+$/, '') : '',
      payFrequency: e?.payFrequency ?? 'MONTHLY',
      currencyCode: e?.currencyCode ?? 'USD',
      bankName: e?.compensationVisible ? (e?.bankName ?? '') : '',
      bankAccountNumber: e?.compensationVisible ? (e?.bankAccountNumber ?? '') : '',
      nationalId: e?.compensationVisible ? (e?.nationalId ?? '') : '',
      taxId: e?.compensationVisible ? (e?.taxId ?? '') : '',
      socialSecurityNo: e?.compensationVisible ? (e?.socialSecurityNo ?? '') : '',
    };
  }, [employee]);

  const save = useApiMutation<FormValues, Employee>({
    resource: ['hr-employees', 'hr-options', 'hr-linkable', 'hr-departments'],
    silentError: true,
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    mutationFn: (v) => {
      const optional = (k: string) => nz(v[k]);
      const body: Record<string, unknown> = {
        firstName: str(v.firstName).trim(),
        lastName: str(v.lastName).trim(),
        email: optional('email'),
        phone: optional('phone'),
        dateOfBirth: optional('dateOfBirth'),
        gender: optional('gender'),
        departmentId: optional('departmentId'),
        jobTitle: optional('jobTitle'),
        managerId: optional('managerId'),
        employmentType: v.employmentType,
        status: v.status,
        hireDate: v.hireDate,
        probationEndDate: optional('probationEndDate'),
        terminationDate: optional('terminationDate'),
        addressLine1: optional('addressLine1'),
        city: optional('city'),
        country: optional('country'),
        emergencyContact: nz(v.emergencyName) && nz(v.emergencyPhone) ? { name: str(v.emergencyName).trim(), phone: str(v.emergencyPhone).trim(), relationship: optional('emergencyRelationship') } : null,
      };
      if (canLink) body.userId = optional('userId');
      if (showComp) {
        if (nz(v.baseSalary)) body.baseSalary = str(v.baseSalary).trim();
        body.payFrequency = v.payFrequency;
        if (nz(v.currencyCode)) body.currencyCode = str(v.currencyCode).trim().toUpperCase();
        for (const k of ['bankName', 'bankAccountNumber', 'nationalId', 'taxId', 'socialSecurityNo']) body[k] = optional(k);
      }
      return editing ? api<Employee>(`/hr/employees/${employee!.id}`, { method: 'PATCH', body }) : api<Employee>('/hr/employees', { method: 'POST', body });
    },
    onSuccess: (e) => onSaved?.(e),
  });

  return (
    <ConfigFormSheet
      open={open}
      onOpenChange={onOpenChange}
      formId="employee-form"
      width="lg"
      title={editing ? t('employees.edit') : t('employees.new')}
      fields={fields}
      initial={initial}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}
