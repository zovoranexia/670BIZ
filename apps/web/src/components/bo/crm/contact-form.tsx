'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormSheet, useApiMutation, useCan, useList } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Field, Input, Select } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/http';
import { useErrorMessage } from '@/components/bo';
import { cleanCustomFields, CustomFieldInputs, fieldErrors, nz, splitTags, useCustomFields, useGroups, useOwners, type Contact } from './crm-shared';

const FORM_ID = 'contact-form';
const LOCALES = ['en', 'pt', 'tet', 'id'] as const;

export interface ContactFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present when editing. */
  contact?: Contact | null;
  /** Name of the parent company, to label the select when it is outside the first page of companies. */
  companyName?: string | null;
  /** Initial kind for a new record. */
  defaultKind?: 'customer' | 'supplier';
  onSaved?: (c: Contact) => void;
}

export function ContactFormSheet(p: ContactFormProps) {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const editing = !!p.contact;
  const canSupplierCreate = useCan('supplier:create');
  const canContactCreate = useCan('contact:create');
  const groups = useGroups();
  const owners = useOwners('contact');
  const defs = useCustomFields('CONTACT');
  const [cf, setCf] = useState<Record<string, unknown>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const opt = z.string().trim();
    return z
      .object({
        type: z.enum(['PERSON', 'COMPANY']),
        isCustomer: z.boolean(),
        isSupplier: z.boolean(),
        name: z.string().trim().min(1, req).max(200),
        firstName: opt.max(100),
        lastName: opt.max(100),
        jobTitle: opt.max(120),
        companyId: opt,
        email: opt.max(200).refine((v) => !v || z.string().email().safeParse(v).success, t('form.errors.email')),
        phone: opt.max(40),
        mobile: opt.max(40),
        website: opt.max(200),
        taxId: opt.max(60),
        code: opt.max(40),
        customerGroupId: opt,
        ownerId: opt,
        source: opt.max(120),
        status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']),
        preferredLocale: opt,
        tags: opt.max(600),
        currencyCode: opt.refine((v) => !v || /^[A-Za-z]{3}$/.test(v), t('form.errors.currency')),
        paymentTermsDays: opt.refine((v) => !v || (/^\d{1,3}$/.test(v) && Number(v) <= 365), t('form.errors.terms')),
        creditLimit: opt.refine((v) => !v || /^\d+(\.\d{1,4})?$/.test(v), tc('errors.invalidAmount')),
        marketingOptOut: z.boolean(),
        addrType: z.enum(['BILLING', 'SHIPPING', 'OTHER']),
        addrLine1: opt.max(200),
        addrLine2: opt.max(200),
        addrCity: opt.max(100),
        addrState: opt.max(100),
        addrPostal: opt.max(20),
        addrCountry: opt,
      })
      .refine((v) => v.isCustomer || v.isSupplier, { message: t('form.errors.kind'), path: ['isCustomer'] });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const initial = (c?: Contact | null): Values => ({
    type: c?.type ?? 'COMPANY',
    isCustomer: c ? c.isCustomer : p.defaultKind !== 'supplier',
    isSupplier: c ? c.isSupplier : p.defaultKind === 'supplier',
    name: c?.name ?? '',
    firstName: c?.firstName ?? '',
    lastName: c?.lastName ?? '',
    jobTitle: c?.jobTitle ?? '',
    companyId: c?.companyId ?? '',
    email: c?.email ?? '',
    phone: c?.phone ?? '',
    mobile: c?.mobile ?? '',
    website: c?.website ?? '',
    taxId: c?.taxId ?? '',
    code: c?.code ?? '',
    customerGroupId: c?.customerGroupId ?? '',
    ownerId: c?.ownerId ?? '',
    source: c?.source ?? '',
    status: c?.status ?? 'ACTIVE',
    preferredLocale: c?.preferredLocale ?? '',
    tags: (c?.tags ?? []).join(', '),
    currencyCode: c?.currencyCode ?? '',
    paymentTermsDays: c?.paymentTermsDays != null ? String(c.paymentTermsDays) : '',
    creditLimit: c?.creditLimit ? String(Number(c.creditLimit)) : '',
    marketingOptOut: c?.marketingOptOut ?? false,
    addrType: 'BILLING',
    addrLine1: '',
    addrLine2: '',
    addrCity: '',
    addrState: '',
    addrPostal: '',
    addrCountry: '',
  });

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(p.contact), mode: 'onBlur' });
  const { register, handleSubmit, reset, watch, setValue, setError, formState } = form;
  const { errors } = formState;
  useEffect(() => {
    if (p.open) {
      reset(initial(p.contact));
      setCf((p.contact?.customFields ?? {}) as Record<string, unknown>);
      setServerErrors({});
      setServerError(null);
    }
  }, [p.open, p.contact?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const type = watch('type');
  const isCustomer = watch('isCustomer');
  const isSupplier = watch('isSupplier');
  const optOut = watch('marketingOptOut');
  const supplierOnly = isSupplier && !isCustomer;

  const companies = useList<Contact>('contacts', '/crm/contacts', { type: 'COMPANY', pageSize: 100 }, { enabled: p.open && type === 'PERSON' });
  const companyOptions = useMemo(() => {
    const rows = (companies.data?.items ?? []).filter((c) => c.id !== p.contact?.id).map((c) => ({ id: c.id, name: c.name }));
    const cur = p.contact?.companyId;
    if (cur && !rows.some((r) => r.id === cur)) rows.unshift({ id: cur, name: p.companyName ?? cur });
    return rows;
  }, [companies.data, p.contact?.id, p.contact?.companyId, p.companyName]);

  const mutation = useApiMutation<Record<string, unknown>, Contact>({
    resource: ['contacts', 'crm-groups', 'owners'],
    silentError: true,
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    mutationFn: async (body) => {
      const { _address, ...rest } = body as { _address?: Record<string, unknown> } & Record<string, unknown>;
      const asSupplier = rest.isSupplier === true && rest.isCustomer === false;
      const base = asSupplier ? '/crm/suppliers' : '/crm/contacts';
      const saved = editing ? await api<Contact>(`${base}/${p.contact!.id}`, { method: 'PATCH', body: rest }) : await api<Contact>(base, { method: 'POST', body: rest });
      if (!editing && _address) {
        try {
          await api(`/crm/contacts/${saved.id}/addresses`, { method: 'POST', body: _address });
        } catch {
          // The contact exists; the address can be added on its page.
        }
      }
      return saved;
    },
    onSuccess: (saved) => {
      p.onOpenChange(false);
      p.onSaved?.(saved);
    },
  });

  const submit = handleSubmit((v) => {
    setServerErrors({});
    setServerError(null);
    const personish = v.type === 'PERSON';
    const body: Record<string, unknown> = {
      type: v.type,
      isCustomer: v.isCustomer,
      isSupplier: v.isSupplier,
      name: v.name,
      firstName: personish ? nz(v.firstName) : null,
      lastName: personish ? nz(v.lastName) : null,
      jobTitle: personish ? nz(v.jobTitle) : null,
      companyId: personish ? nz(v.companyId) : null,
      email: nz(v.email)?.toLowerCase() ?? null,
      phone: nz(v.phone),
      mobile: nz(v.mobile),
      website: nz(v.website),
      taxId: nz(v.taxId),
      code: nz(v.code),
      customerGroupId: nz(v.customerGroupId),
      ownerId: nz(v.ownerId),
      source: nz(v.source),
      status: v.status,
      preferredLocale: nz(v.preferredLocale),
      tags: splitTags(v.tags),
      currencyCode: nz(v.currencyCode)?.toUpperCase() ?? null,
      paymentTermsDays: v.paymentTermsDays ? Number(v.paymentTermsDays) : null,
      creditLimit: nz(v.creditLimit),
      marketingOptOut: v.marketingOptOut,
      customFields: cleanCustomFields(cf),
    };
    if (!editing && v.addrLine1.trim()) {
      body._address = { type: v.addrType, isDefault: true, line1: v.addrLine1.trim(), line2: nz(v.addrLine2), city: nz(v.addrCity), state: nz(v.addrState), postalCode: nz(v.addrPostal), country: v.addrCountry || null };
    }
    mutation.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        const known: Record<string, string> = {};
        for (const [path, message] of Object.entries(fe)) {
          if (path.startsWith('customFields.')) known[path] = message;
          else if (path in v) setError(path as keyof Values, { message });
          else known[path] = message;
        }
        setServerErrors(known);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
        else if (Object.keys(known).some((k) => !k.startsWith('customFields.'))) setServerError(Object.values(known).join(' '));
      },
    });
  });

  const err = (k: keyof Values) => errors[k]?.message as string | undefined;

  return (
    <FormSheet
      open={p.open}
      onOpenChange={p.onOpenChange}
      width="lg"
      title={editing ? t('form.titleEdit') : t('form.titleCreate')}
      footer={
        <>
          <Button variant="outline" onClick={() => p.onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} noValidate className="space-y-5">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">{t('form.sections.general')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="cf-type" label={t('fields.type')}>
              {(a) => (
                <Select {...a} {...register('type')}>
                  <option value="COMPANY">{t('type.COMPANY')}</option>
                  <option value="PERSON">{t('type.PERSON')}</option>
                </Select>
              )}
            </Field>
            <Field id="cf-status" label={t('fields.status')}>
              {(a) => (
                <Select {...a} {...register('status')}>
                  {(['ACTIVE', 'INACTIVE', 'BLOCKED'] as const).map((s) => (
                    <option key={s} value={s}>
                      {t(`status.${s}` as 'status.ACTIVE')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div role="group" aria-label={t('fields.kind')} className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" {...register('isCustomer')} />
              {t('fields.customer')}
            </label>
            {canSupplierCreate || p.contact?.isSupplier ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 rounded border-border-strong accent-[rgb(var(--brand-primary))]" {...register('isSupplier')} />
                {t('fields.supplier')}
              </label>
            ) : null}
          </div>
          {err('isCustomer') ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {err('isCustomer')}
            </p>
          ) : null}
          {supplierOnly && !canContactCreate && !editing ? <p className="text-xs text-muted-foreground">{t('form.supplierOnlyHint')}</p> : null}
          <Field id="cf-name" label={type === 'PERSON' ? t('fields.fullName') : t('fields.companyName')} required error={err('name') ?? serverErrors.name}>
            {(a) => <Input {...a} {...register('name')} autoComplete="off" />}
          </Field>
          {type === 'PERSON' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="cf-first" label={t('fields.firstName')} error={err('firstName')}>
                {(a) => <Input {...a} {...register('firstName')} />}
              </Field>
              <Field id="cf-last" label={t('fields.lastName')} error={err('lastName')}>
                {(a) => <Input {...a} {...register('lastName')} />}
              </Field>
              <Field id="cf-job" label={t('fields.jobTitle')} error={err('jobTitle')}>
                {(a) => <Input {...a} {...register('jobTitle')} />}
              </Field>
              <Field id="cf-company" label={t('fields.parentCompany')} error={err('companyId') ?? serverErrors.companyId}>
                {(a) => (
                  <Select {...a} {...register('companyId')}>
                    <option value="">{t('fields.noCompany')}</option>
                    {companyOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">{t('form.sections.contact')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="cf-email" label={tc('fields.email')} error={err('email') ?? serverErrors.email}>
              {(a) => <Input {...a} type="email" autoComplete="off" {...register('email')} />}
            </Field>
            <Field id="cf-phone" label={tc('fields.phone')} error={err('phone')}>
              {(a) => <Input {...a} type="tel" {...register('phone')} />}
            </Field>
            <Field id="cf-mobile" label={t('fields.mobile')} error={err('mobile')}>
              {(a) => <Input {...a} type="tel" {...register('mobile')} />}
            </Field>
            <Field id="cf-website" label={t('fields.website')} error={err('website')}>
              {(a) => <Input {...a} {...register('website')} />}
            </Field>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">{t('form.sections.commercial')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="cf-code" label={t('fields.code')} hint={t('form.codeHint')} error={err('code') ?? serverErrors.code}>
              {(a) => <Input {...a} {...register('code')} />}
            </Field>
            <Field id="cf-tax" label={t('fields.taxId')} error={err('taxId')}>
              {(a) => <Input {...a} {...register('taxId')} />}
            </Field>
            <Field id="cf-group" label={t('fields.group')} error={err('customerGroupId')}>
              {(a) => (
                <Select {...a} {...register('customerGroupId')}>
                  <option value="">{t('fields.noGroup')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="cf-owner" label={t('fields.owner')} error={err('ownerId')}>
              {(a) => (
                <Select {...a} {...register('ownerId')}>
                  <option value="">{t('fields.noOwner')}</option>
                  {owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="cf-terms" label={t('fields.paymentTerms')} hint={t('form.termsHint')} error={err('paymentTermsDays')}>
              {(a) => <Input {...a} inputMode="numeric" {...register('paymentTermsDays')} />}
            </Field>
            <Field id="cf-credit" label={t('fields.creditLimit')} error={err('creditLimit') ?? serverErrors.creditLimit}>
              {(a) => <Input {...a} inputMode="decimal" {...register('creditLimit')} />}
            </Field>
            <Field id="cf-currency" label={t('fields.currency')} hint={t('form.currencyHint')} error={err('currencyCode') ?? serverErrors.currencyCode}>
              {(a) => <Input {...a} maxLength={3} className="uppercase" {...register('currencyCode')} />}
            </Field>
            <Field id="cf-locale" label={t('fields.language')} error={err('preferredLocale')}>
              {(a) => (
                <Select {...a} {...register('preferredLocale')}>
                  <option value="">{t('fields.noLanguage')}</option>
                  {LOCALES.map((l) => (
                    <option key={l} value={l}>
                      {t(`languages.${l}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="cf-source" label={t('fields.source')} error={err('source')}>
              {(a) => <Input {...a} {...register('source')} />}
            </Field>
            <Field id="cf-tags" label={t('fields.tags')} hint={t('form.tagsHint')} error={err('tags')}>
              {(a) => <Input {...a} {...register('tags')} />}
            </Field>
          </div>
        </fieldset>

        <CustomFieldInputs defs={defs} values={cf} onChange={(k, v) => setCf((cur) => ({ ...cur, [k]: v }))} errors={serverErrors} idPrefix="contact-cf" />

        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold">{t('form.sections.marketing')}</legend>
          <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3">
            <div>
              <label htmlFor="cf-optout" className="text-sm font-medium">
                {t('fields.marketingOptOut')}
              </label>
              <p className="text-xs text-muted-foreground">{t('form.optOutHint')}</p>
            </div>
            <Switch id="cf-optout" checked={optOut} onCheckedChange={(c) => setValue('marketingOptOut', c, { shouldDirty: true })} />
          </div>
        </fieldset>

        {!editing ? (
          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-semibold">{t('form.sections.address')}</legend>
            <p className="text-xs text-muted-foreground">{t('form.addressHint')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="cf-atype" label={t('fields.addressType')}>
                {(a) => (
                  <Select {...a} {...register('addrType')}>
                    {(['BILLING', 'SHIPPING', 'OTHER'] as const).map((s) => (
                      <option key={s} value={s}>
                        {t(`addressType.${s}`)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field id="cf-aline1" label={t('fields.line1')} error={err('addrLine1')}>
                {(a) => <Input {...a} autoComplete="off" {...register('addrLine1')} />}
              </Field>
              <Field id="cf-aline2" label={t('fields.line2')} error={err('addrLine2')}>
                {(a) => <Input {...a} {...register('addrLine2')} />}
              </Field>
              <Field id="cf-acity" label={t('fields.city')} error={err('addrCity')}>
                {(a) => <Input {...a} {...register('addrCity')} />}
              </Field>
              <Field id="cf-astate" label={t('fields.state')} error={err('addrState')}>
                {(a) => <Input {...a} {...register('addrState')} />}
              </Field>
              <Field id="cf-apostal" label={t('fields.postalCode')} error={err('addrPostal')}>
                {(a) => <Input {...a} {...register('addrPostal')} />}
              </Field>
              <Field id="cf-acountry" label={t('fields.country')}>
                {(a) => <CountrySelect {...a} placeholder={t('fields.noCountry')} {...register('addrCountry')} />}
              </Field>
            </div>
          </fieldset>
        ) : null}
      </form>
    </FormSheet>
  );
}
