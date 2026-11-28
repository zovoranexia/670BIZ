'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ArrowLeft, Banknote, CreditCard, LifeBuoy, Mail, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CountrySelect } from '@/components/ui/country-select';
import { Field, Input, Select } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/format';
import { EmptyState, ErrorState, FormSheet, PageHeader, Skeleton, StatCard, StatusBadge, boKey, useApiMutation, useCan, useConfirm, useErrorMessage, useResource, useToast } from '@/components/bo';
import { ContactFormSheet } from './contact-form';
import { fieldErrors, formatCustomValue, nz, useBaseCurrency, useCustomFields, useFieldLabel, useOwners, type Contact, type ContactAddress, type CustomerGroup, type Interaction } from './crm-shared';
import { InteractionTimeline } from './interactions';

interface Profile {
  contact: Contact & {
    addresses: ContactAddress[];
    customerGroup: CustomerGroup | null;
    company: { id: string; name: string; email: string | null; phone: string | null } | null;
    people: { id: string; name: string; jobTitle: string | null; email: string | null; phone: string | null; mobile: string | null }[];
  };
  interactions: Interaction[] | null;
  invoices: { id: string; number: string; status: string; issueDate: string; dueDate: string | null; currencyCode: string; total: string; balanceDue: string }[] | null;
  openTickets: { id: string; number: string; subject: string; status: string; priority: string; lastActivityAt: string }[] | null;
  balance: string | null;
  balanceByCurrency: Record<string, string> | null;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className="grid grid-cols-3 gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function ContactDetailView({ id }: { id: string }) {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const base = useBaseCurrency();
  const owners = useOwners('contact');
  const defs = useCustomFields('CONTACT');
  const fieldLabel = useFieldLabel();
  const canUpdate = useCan('contact:update');
  const canDelete = useCan('contact:delete');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const path = `/crm/contacts/${id}`;
  const q = useResource<Profile>('contacts', path);

  if (q.isError) {
    return (
      <>
        <BackLink />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }
  if (!q.data) {
    return (
      <div aria-busy="true" aria-label={tc('table.loading')} className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const { contact: c, invoices, openTickets, balance, balanceByCurrency } = q.data;
  const supplierOnly = c.isSupplier && !c.isCustomer;
  const ownerName = owners.find((o) => o.id === c.ownerId)?.name;
  const balanceText =
    balanceByCurrency && Object.keys(balanceByCurrency).length
      ? Object.entries(balanceByCurrency)
          .map(([cur, v]) => formatMoney(v, cur))
          .join(' + ')
      : balance !== null
        ? formatMoney(balance, base)
        : undefined;

  const remove = async () => {
    if (!(await confirm({ danger: true, title: t('detail.deleteTitle', { name: c.name }), body: t('detail.deleteBody') }))) return;
    setDeleting(true);
    try {
      await api(supplierOnly ? `/crm/suppliers/${id}` : path, { method: 'DELETE' });
      qc.removeQueries({ queryKey: boKey('contacts', 'one', path) });
      void qc.invalidateQueries({ queryKey: ['bo', 'contacts'] });
      toast.success(tc('toast.deleted'));
      router.push('/app/crm/contacts');
    } catch (e) {
      toast.error(message(e));
      setDeleting(false);
    }
  };

  const tabs = [
    { v: 'overview', show: true },
    { v: 'timeline', show: q.data.interactions !== null }, // null = the caller may not read interactions (the list would answer 403)
    { v: 'invoices', show: invoices !== null },
    { v: 'tickets', show: openTickets !== null },
    { v: 'addresses', show: true },
    { v: 'people', show: c.type === 'COMPANY' },
  ].filter((x) => x.show);

  return (
    <div>
      <BackLink />
      <PageHeader
        title={c.name}
        subtitle={[c.code, c.jobTitle, c.company?.name].filter(Boolean).join(' · ') || undefined}
        actions={
          <>
            {canUpdate ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {tc('actions.edit')}
              </Button>
            ) : null}
            {canDelete ? (
              <Button variant="outline" size="sm" onClick={() => void remove()} disabled={deleting} className="text-danger hover:bg-danger-soft">
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {tc('actions.delete')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <StatusBadge status={c.status} label={t(`status.${c.status}`)} />
        <Badge tone="neutral">{t(`type.${c.type}`)}</Badge>
        {c.isCustomer ? <Badge tone="brand">{t('fields.customer')}</Badge> : null}
        {c.isSupplier ? <Badge tone="accent">{t('fields.supplier')}</Badge> : null}
        {c.marketingOptOut ? <Badge tone="warning">{t('badges.optOut')}</Badge> : null}
        {c.customerGroup ? <Badge tone="info">{c.customerGroup.name}</Badge> : null}
        {c.tags.map((tag) => (
          <Badge key={tag} tone="neutral">
            {tag}
          </Badge>
        ))}
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {balanceText !== undefined ? <StatCard label={t('detail.balance')} value={balanceText} hint={t('detail.balanceHint')} icon={Banknote} tone={balance && Number(balance) > 0 ? 'warning' : 'default'} /> : null}
        {openTickets !== null ? <StatCard label={t('detail.openTickets')} value={String(openTickets.length)} icon={LifeBuoy} /> : null}
        <StatCard label={t('fields.creditLimit')} value={c.creditLimit ? formatMoney(c.creditLimit, c.currencyCode ?? base) : t('detail.none')} hint={c.paymentTermsDays != null ? t('detail.terms', { days: c.paymentTermsDays }) : undefined} icon={CreditCard} />
      </div>

      <Tabs defaultValue="overview">
        <TabsList className="max-w-full overflow-x-auto" aria-label={t('detail.sections')}>
          {tabs.map((x) => (
            <TabsTrigger key={x.v} value={x.v}>
              {t(`detail.tabs.${x.v}` as 'detail.tabs.overview')}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="p-4 pb-1">
                <CardTitle className="text-base">{t('detail.contactInfo')}</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <dl className="divide-y divide-border">
                  <Row label={tc('fields.email')}>{c.email ? <a className="inline-flex items-center gap-1.5 text-brand-primary hover:underline" href={`mailto:${c.email}`}><Mail className="h-3.5 w-3.5" aria-hidden="true" />{c.email}</a> : null}</Row>
                  <Row label={tc('fields.phone')}>{c.phone ? <a className="inline-flex items-center gap-1.5 text-brand-primary hover:underline" href={`tel:${c.phone}`}><Phone className="h-3.5 w-3.5" aria-hidden="true" />{c.phone}</a> : null}</Row>
                  <Row label={t('fields.mobile')}>{c.mobile}</Row>
                  <Row label={t('fields.website')}>{c.website}</Row>
                  <Row label={t('fields.parentCompany')}>{c.company ? <Link className="text-brand-primary hover:underline" href={`/app/crm/contacts/${c.company.id}`}>{c.company.name}</Link> : null}</Row>
                  <Row label={t('fields.jobTitle')}>{c.jobTitle}</Row>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="p-4 pb-1">
                <CardTitle className="text-base">{t('detail.commercial')}</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <dl className="divide-y divide-border">
                  <Row label={t('fields.code')}>{c.code}</Row>
                  <Row label={t('fields.taxId')}>{c.taxId}</Row>
                  <Row label={t('fields.group')}>{c.customerGroup ? `${c.customerGroup.name} (${Number(c.customerGroup.discountPercent)}%)` : null}</Row>
                  <Row label={t('fields.owner')}>{ownerName}</Row>
                  <Row label={t('fields.currency')}>{c.currencyCode}</Row>
                  <Row label={t('fields.source')}>{c.source}</Row>
                  <Row label={t('fields.language')}>{c.preferredLocale ? t(`languages.${c.preferredLocale}`) : null}</Row>
                  <Row label={t('fields.marketingOptOut')}>{c.marketingOptOut ? tc('actions.yes') : tc('actions.no')}</Row>
                  <Row label={tc('fields.createdAt')}>{formatDate(c.createdAt, locale)}</Row>
                </dl>
              </CardContent>
            </Card>
            {defs.length ? (
              <Card className="lg:col-span-2">
                <CardHeader className="p-4 pb-1">
                  <CardTitle className="text-base">{t('customFields.title')}</CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-1">
                  <dl className="divide-y divide-border sm:columns-2">
                    {defs.map((d) => (
                      <Row key={d.id} label={fieldLabel(d)}>
                        {formatCustomValue(c.customFields?.[d.key], tc('actions.yes'), tc('actions.no'))}
                      </Row>
                    ))}
                  </dl>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </TabsContent>

        {q.data.interactions !== null ? (
          <TabsContent value="timeline">
            <InteractionTimeline target={{ contactId: id }} />
          </TabsContent>
        ) : null}

        {invoices !== null ? (
          <TabsContent value="invoices">
            {invoices.length === 0 ? (
              <EmptyState title={t('detail.noInvoices')} />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[32rem] text-sm">
                  <caption className="sr-only">{t('detail.tabs.invoices')}</caption>
                  <thead className="bg-surface-sunken text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2.5 text-left">{t('detail.invoice.number')}</th>
                      <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.status')}</th>
                      <th scope="col" className="px-3 py-2.5 text-left">{tc('fields.date')}</th>
                      <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.total')}</th>
                      <th scope="col" className="px-3 py-2.5 text-right">{tc('fields.balance')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {invoices.map((i) => (
                      <tr key={i.id}>
                        <td className="px-3 py-2.5">
                          <Link className="font-semibold hover:text-brand-primary hover:underline" href={`/app/sales/invoices/${i.id}`}>
                            {i.number}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={i.status} label={t(`invoiceStatus.${i.status}` as 'invoiceStatus.PAID')} />
                        </td>
                        <td className="px-3 py-2.5">{formatDate(i.issueDate, locale)}</td>
                        <td className="tabular px-3 py-2.5 text-right">{formatMoney(i.total, i.currencyCode)}</td>
                        <td className="tabular px-3 py-2.5 text-right">{formatMoney(i.balanceDue, i.currencyCode)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        ) : null}

        {openTickets !== null ? (
          <TabsContent value="tickets">
            {openTickets.length === 0 ? (
              <EmptyState title={t('detail.noTickets')} />
            ) : (
              <ul className="space-y-2">
                {openTickets.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3">
                    <div className="min-w-0">
                      <Link className="font-semibold hover:text-brand-primary hover:underline" href={`/app/support/tickets/${k.id}`}>
                        {k.number} · {k.subject}
                      </Link>
                      <p className="text-xs text-muted-foreground">{formatDate(k.lastActivityAt, locale)}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge tone="neutral">{t(`ticketPriority.${k.priority}` as 'ticketPriority.LOW')}</Badge>
                      <StatusBadge status={k.status} label={t(`ticketStatus.${k.status}` as 'ticketStatus.OPEN')} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        ) : null}

        <TabsContent value="addresses">
          <AddressesPanel contactId={id} addresses={c.addresses} canEdit={canUpdate} />
        </TabsContent>

        {c.type === 'COMPANY' ? (
          <TabsContent value="people">
            {c.people.length === 0 ? (
              <EmptyState title={t('detail.noPeople')} />
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {c.people.map((p) => (
                  <li key={p.id} className="rounded-xl border border-border bg-surface p-3">
                    <Link className="font-semibold hover:text-brand-primary hover:underline" href={`/app/crm/contacts/${p.id}`}>
                      {p.name}
                    </Link>
                    {p.jobTitle ? <p className="text-xs text-muted-foreground">{p.jobTitle}</p> : null}
                    <p className="mt-1 text-sm">{[p.email, p.mobile ?? p.phone].filter(Boolean).join(' · ')}</p>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        ) : null}
      </Tabs>

      <ContactFormSheet open={editing} onOpenChange={setEditing} contact={c} companyName={c.company?.name} />
    </div>
  );
}

function BackLink() {
  const t = useTranslations('bo.crm');
  return (
    <Link href="/app/crm/contacts" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {t('detail.back')}
    </Link>
  );
}

// ------------------------------------------------------------------------------------------------ addresses
function AddressesPanel({ contactId, addresses, canEdit }: { contactId: string; addresses: ContactAddress[]; canEdit: boolean }) {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const [editing, setEditing] = useState<ContactAddress | 'new' | null>(null);
  const remove = useApiMutation<string>({
    resource: 'contacts',
    successMessage: tc('toast.deleted'),
    mutationFn: (addressId) => api(`/crm/contacts/${contactId}/addresses/${addressId}`, { method: 'DELETE' }),
  });
  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('address.add')}
          </Button>
        </div>
      ) : null}
      {addresses.length === 0 ? (
        <EmptyState title={t('address.empty')} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {addresses.map((a) => (
            <li key={a.id} className="rounded-xl border border-border bg-surface p-4">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Badge tone="neutral">{t(`addressType.${a.type}`)}</Badge>
                  {a.isDefault ? <Badge tone="success">{t('address.default')}</Badge> : null}
                </div>
                {canEdit ? (
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('address.edit')} onClick={() => setEditing(a)}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-danger"
                      aria-label={t('address.delete')}
                      onClick={async () => {
                        if (await confirm({ danger: true, body: t('address.deleteBody') })) remove.mutate(a.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <address className="text-sm not-italic">
                {a.line1}
                {a.line2 ? <><br />{a.line2}</> : null}
                <br />
                {[a.postalCode, a.city, a.state].filter(Boolean).join(' ')}
                {a.country ? <><br />{a.country}</> : null}
              </address>
            </li>
          ))}
        </ul>
      )}
      <AddressSheet contactId={contactId} address={editing === 'new' ? null : editing} open={editing !== null} onOpenChange={(o) => (o ? undefined : setEditing(null))} />
    </div>
  );
}

function AddressSheet({ contactId, address, open, onOpenChange }: { contactId: string; address: ContactAddress | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('bo.crm');
  const tc = useTranslations('bo.common');
  const errorMessage = useErrorMessage();
  const [serverError, setServerError] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z.object({
        type: z.enum(['BILLING', 'SHIPPING', 'OTHER']),
        isDefault: z.boolean(),
        line1: z.string().trim().min(1, tc('errors.required')).max(200),
        line2: z.string().trim().max(200),
        city: z.string().trim().max(100),
        state: z.string().trim().max(100),
        postalCode: z.string().trim().max(20),
        country: z.string(),
      }),
    [tc],
  );
  type Values = z.infer<typeof schema>;
  const toValues = (a: ContactAddress | null): Values => ({ type: a?.type ?? 'BILLING', isDefault: a?.isDefault ?? false, line1: a?.line1 ?? '', line2: a?.line2 ?? '', city: a?.city ?? '', state: a?.state ?? '', postalCode: a?.postalCode ?? '', country: a?.country ?? '' });
  const { register, handleSubmit, reset, setValue, watch, setError, formState } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(address) });
  useEffect(() => {
    if (open) {
      reset(toValues(address));
      setServerError(null);
    }
  }, [open, address?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>>({
    resource: 'contacts',
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: (body) => (address ? api(`/crm/contacts/${contactId}/addresses/${address.id}`, { method: 'PATCH', body }) : api(`/crm/contacts/${contactId}/addresses`, { method: 'POST', body })),
    onSuccess: () => onOpenChange(false),
  });
  const submit = handleSubmit((v) => {
    setServerError(null);
    mutation.mutate(
      { type: v.type, isDefault: v.isDefault, line1: v.line1, line2: nz(v.line2), city: nz(v.city), state: nz(v.state), postalCode: nz(v.postalCode), country: v.country || null },
      {
        onError: (e) => {
          const fe = fieldErrors(e);
          let handled = false;
          for (const [path, message] of Object.entries(fe)) {
            if (path in v) {
              setError(path as keyof Values, { message });
              handled = true;
            }
          }
          if (!handled) setServerError(errorMessage(e));
        },
      },
    );
  });
  const err = (k: keyof Values) => formState.errors[k]?.message as string | undefined;
  const isDefault = watch('isDefault');

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={address ? t('address.editTitle') : t('address.addTitle')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button type="submit" form="address-form" disabled={mutation.isPending}>
            {tc('actions.save')}
          </Button>
        </>
      }
    >
      <form id="address-form" onSubmit={submit} noValidate className="space-y-3">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        ) : null}
        <Field id="ad-type" label={t('fields.addressType')}>
          {(a) => (
            <Select {...a} {...register('type')}>
              {(['BILLING', 'SHIPPING', 'OTHER'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`addressType.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="ad-line1" label={t('fields.line1')} required error={err('line1')}>
          {(a) => <Input {...a} {...register('line1')} />}
        </Field>
        <Field id="ad-line2" label={t('fields.line2')} error={err('line2')}>
          {(a) => <Input {...a} {...register('line2')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ad-city" label={t('fields.city')} error={err('city')}>
            {(a) => <Input {...a} {...register('city')} />}
          </Field>
          <Field id="ad-state" label={t('fields.state')} error={err('state')}>
            {(a) => <Input {...a} {...register('state')} />}
          </Field>
          <Field id="ad-postal" label={t('fields.postalCode')} error={err('postalCode')}>
            {(a) => <Input {...a} {...register('postalCode')} />}
          </Field>
          <Field id="ad-country" label={t('fields.country')}>
            {(a) => <CountrySelect {...a} placeholder={t('fields.noCountry')} {...register('country')} />}
          </Field>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
          <label htmlFor="ad-default" className="text-sm font-medium">
            {t('address.makeDefault')}
          </label>
          <Switch id="ad-default" checked={isDefault} onCheckedChange={(c) => setValue('isDefault', c, { shouldDirty: true })} />
        </div>
      </form>
    </FormSheet>
  );
}
