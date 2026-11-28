'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Copy, ExternalLink, Save, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorState, PageHeader, Skeleton, useApiMutation, useCan, useResource, useToast } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/http';
import { SESSION_KEY } from '@/lib/session';
import { cn } from '@/lib/utils';
import { FieldGrid, HEX, MIN_TEXT_CONTRAST, ReadOnlyNote, SectionCard, contrastWithWhite, fieldErrors, useSettingsError } from './settings-ui';

interface Org {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  taxId: string | null;
  registrationNumber: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string;
  timezone: string;
  baseCurrencyCode: string;
  defaultLocale: 'en' | 'pt' | 'tet' | 'id';
  dateFormat: string;
  fiscalYearStartMonth: number;
  defaultPaymentTermsDays: number;
  invoiceFooter: string | null;
  invoiceTerms: string | null;
  logoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
  portalEnabled: boolean;
}
interface CurrencyRow {
  code: string;
  name: string;
  isActive: boolean;
}

const TABS = ['profile', 'address', 'locale', 'invoice', 'branding'] as const;
type Tab = (typeof TABS)[number];
const TAB_OF: Record<string, Tab> = {
  name: 'profile', legalName: 'profile', taxId: 'profile', registrationNumber: 'profile', email: 'profile', phone: 'profile', website: 'profile',
  addressLine1: 'address', addressLine2: 'address', city: 'address', state: 'address', postalCode: 'address', country: 'address',
  timezone: 'locale', baseCurrencyCode: 'locale', defaultLocale: 'locale', dateFormat: 'locale', fiscalYearStartMonth: 'locale', defaultPaymentTermsDays: 'locale',
  invoiceFooter: 'invoice', invoiceTerms: 'invoice',
  logoUrl: 'branding', brandPrimaryHex: 'branding', brandAccentHex: 'branding', portalEnabled: 'branding',
};
const DATE_FORMATS = ['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd', 'dd.MM.yyyy'] as const;
const LOCALES = ['en', 'pt', 'tet', 'id'] as const;
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

function timeZones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    list = [];
  }
  if (!list.length) list = ['UTC', 'Asia/Dili', 'Asia/Jakarta', 'Europe/Lisbon', 'Australia/Darwin'];
  return list.includes(current) ? list : [current, ...list];
}

/** `#RRGGBB` or empty. */
function ColorField({ id, label, value, onChange, disabled, error, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; disabled: boolean; error?: string; hint?: string }) {
  const valid = HEX.test(value);
  return (
    <Field id={id} label={label} error={error} hint={hint}>
      {(aria) => (
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={label}
            value={valid ? value : '#0B4F5C'}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            disabled={disabled}
            className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-border-strong bg-surface p-1 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <Input {...aria} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="#RRGGBB" maxLength={7} disabled={disabled} spellCheck={false} className="font-mono uppercase" />
        </div>
      )}
    </Field>
  );
}

function ContrastResult({ pass, label }: { pass: boolean; label: string }) {
  return (
    <p role="status" className={cn('mt-2 flex items-center gap-1.5 text-xs font-semibold', pass ? 'text-success' : 'text-danger')}>
      {pass ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <X className="h-3.5 w-3.5" aria-hidden="true" />}
      {label}
    </p>
  );
}

export function OrganizationView() {
  const t = useTranslations('bo.settings.organization');
  const tc = useTranslations('bo.common');
  const org = useResource<Org>('organization', '/organization');
  const canEdit = useCan('organization:update');
  const canCurrencies = useCan('currency:read');
  const currencies = useResource<CurrencyRow[]>('currencies', canCurrencies ? '/currencies' : null);

  if (org.isError) return <><PageHeader title={t('title')} /><ErrorState error={org.error} onRetry={() => void org.refetch()} /></>;
  if (!org.data) {
    return (
      <div>
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <div className="space-y-3" aria-busy="true" aria-label={tc('table.loading')}>
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }
  return <OrgForm org={org.data} canEdit={canEdit} currencies={currencies.data ?? null} />;
}

function OrgForm({ org, canEdit, currencies }: { org: Org; canEdit: boolean; currencies: CurrencyRow[] | null }) {
  const t = useTranslations('bo.settings.organization');
  const tc = useTranslations('bo.common');
  const toast = useToast();
  const qc = useQueryClient();
  const errorMessage = useSettingsError();
  const [tab, setTab] = useState<Tab>('profile');
  const [serverError, setServerError] = useState<string | null>(null);
  const [origin, setOrigin] = useState('');
  const [logoBroken, setLogoBroken] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const opt = z.string().trim();
    return z.object({
      name: z.string().trim().min(2, req).max(160),
      legalName: opt.max(200),
      taxId: opt.max(60),
      registrationNumber: opt.max(60),
      email: opt.max(200).refine((v) => !v || z.string().email().safeParse(v).success, t('errors.email')),
      phone: opt.max(40),
      website: opt.max(200).refine((v) => !v || z.string().url().safeParse(v).success, t('errors.url')),
      addressLine1: opt.max(200),
      addressLine2: opt.max(200),
      city: opt.max(100),
      state: opt.max(100),
      postalCode: opt.max(20),
      country: z.string().trim().length(2, t('errors.country')),
      timezone: z.string().trim().min(1, req),
      baseCurrencyCode: z.string().trim().length(3, req),
      defaultLocale: z.enum(LOCALES),
      dateFormat: z.enum(DATE_FORMATS),
      fiscalYearStartMonth: z.string().min(1, req),
      defaultPaymentTermsDays: z.string().regex(/^\d{1,3}$/, tc('errors.invalidNumber')).refine((v) => Number(v) <= 365, t('errors.terms')),
      invoiceFooter: opt.max(1000),
      invoiceTerms: opt.max(5000),
      logoUrl: opt.max(500).refine((v) => !v || (/^https?:\/\//i.test(v) && URL.canParse(v)), t('errors.logoUrl')),
      brandPrimaryHex: opt.refine((v) => !v || HEX.test(v), t('errors.hex')).refine((v) => !v || !HEX.test(v) || contrastWithWhite(v) >= MIN_TEXT_CONTRAST, t('errors.contrast', { minimum: MIN_TEXT_CONTRAST })),
      brandAccentHex: opt.refine((v) => !v || HEX.test(v), t('errors.hex')),
      portalEnabled: z.boolean(),
    });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const toValues = (o: Org): Values => ({
    name: o.name, legalName: o.legalName ?? '', taxId: o.taxId ?? '', registrationNumber: o.registrationNumber ?? '', email: o.email ?? '', phone: o.phone ?? '', website: o.website ?? '',
    addressLine1: o.addressLine1 ?? '', addressLine2: o.addressLine2 ?? '', city: o.city ?? '', state: o.state ?? '', postalCode: o.postalCode ?? '', country: o.country,
    timezone: o.timezone, baseCurrencyCode: o.baseCurrencyCode, defaultLocale: o.defaultLocale, dateFormat: o.dateFormat as Values['dateFormat'], fiscalYearStartMonth: String(o.fiscalYearStartMonth),
    defaultPaymentTermsDays: String(o.defaultPaymentTermsDays), invoiceFooter: o.invoiceFooter ?? '', invoiceTerms: o.invoiceTerms ?? '', logoUrl: o.logoUrl ?? '',
    brandPrimaryHex: o.brandPrimaryHex ?? '', brandAccentHex: o.brandAccentHex ?? '', portalEnabled: o.portalEnabled,
  });

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(org), mode: 'onBlur' });
  const { register, handleSubmit, setError, reset, watch, setValue, formState } = form;
  const { errors, isDirty } = formState;
  useEffect(() => reset(toValues(org)), [org]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutation = useApiMutation<Record<string, unknown>, Org>({
    resource: ['organization', 'orgs'],
    mutationFn: (body) => api<Org>('/organization', { method: 'PATCH', body }),
    successMessage: tc('toast.saved'),
    silentError: true,
    onSuccess: () => {
      setServerError(null);
      void qc.invalidateQueries({ queryKey: SESSION_KEY }); // organization name / logo shown by the shell
    },
  });

  const nz = (v: string) => (v.trim() === '' ? null : v.trim());
  const submit = handleSubmit(
    (v) => {
      setServerError(null);
      const body: Record<string, unknown> = {
        name: v.name, legalName: nz(v.legalName), taxId: nz(v.taxId), registrationNumber: nz(v.registrationNumber), email: nz(v.email)?.toLowerCase() ?? null, phone: nz(v.phone), website: nz(v.website),
        addressLine1: nz(v.addressLine1), addressLine2: nz(v.addressLine2), city: nz(v.city), state: nz(v.state), postalCode: nz(v.postalCode), country: v.country.toUpperCase(),
        timezone: v.timezone, defaultLocale: v.defaultLocale, dateFormat: v.dateFormat, fiscalYearStartMonth: Number(v.fiscalYearStartMonth), defaultPaymentTermsDays: Number(v.defaultPaymentTermsDays),
        invoiceFooter: nz(v.invoiceFooter), invoiceTerms: nz(v.invoiceTerms), logoUrl: nz(v.logoUrl), brandPrimaryHex: nz(v.brandPrimaryHex)?.toUpperCase() ?? null, brandAccentHex: nz(v.brandAccentHex)?.toUpperCase() ?? null,
        portalEnabled: v.portalEnabled,
      };
      if (v.baseCurrencyCode.toUpperCase() !== org.baseCurrencyCode) body.baseCurrencyCode = v.baseCurrencyCode.toUpperCase();
      mutation.mutate(body, {
        onError: (e) => {
          const fe = fieldErrors(e);
          let focused: Tab | null = null;
          for (const [path, message] of Object.entries(fe)) {
            if (path in TAB_OF) {
              setError(path as keyof Values, { message });
              focused ??= TAB_OF[path]!;
            }
          }
          if (focused) setTab(focused);
          else {
            setServerError(errorMessage(e));
            if ((e as { code?: string }).code === 'BASE_CURRENCY_LOCKED') setTab('locale');
            if ((e as { code?: string }).code === 'BRAND_CONTRAST_TOO_LOW') setTab('branding');
          }
        },
      });
    },
    (errs: FieldErrors<Values>) => {
      const first = Object.keys(errs)[0];
      if (first && TAB_OF[first]) setTab(TAB_OF[first]!);
    },
  );

  const zones = useMemo(() => timeZones(org.timezone), [org.timezone]);
  const primary = watch('brandPrimaryHex');
  const accent = watch('brandAccentHex');
  const logoUrl = watch('logoUrl');
  const portalEnabled = watch('portalEnabled');
  const baseCurrency = watch('baseCurrencyCode');
  const portalUrl = `${origin}/portal/${org.slug}`;
  const contrast = (hex: string, requireAA: boolean) => {
    if (!HEX.test(hex)) return null;
    const ratio = contrastWithWhite(hex).toFixed(2);
    const pass = requireAA ? contrastWithWhite(hex) >= MIN_TEXT_CONTRAST : contrastWithWhite(hex) >= 3;
    const label = requireAA ? (pass ? t('contrast.passText', { ratio }) : t('contrast.failText', { ratio, minimum: MIN_TEXT_CONTRAST })) : pass ? t('contrast.passGraphics', { ratio }) : t('contrast.failGraphics', { ratio });
    return <ContrastResult pass={pass} label={label} />;
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(portalUrl);
      toast.success(t('portal.copied'));
    } catch {
      toast.error(t('portal.copyFailed'));
    }
  };
  useEffect(() => setLogoBroken(false), [logoUrl]);

  const currencyOptions = useMemo(() => {
    const list = (currencies ?? []).filter((c) => c.isActive || c.code === org.baseCurrencyCode);
    return list.some((c) => c.code === org.baseCurrencyCode) ? list : [{ code: org.baseCurrencyCode, name: org.baseCurrencyCode, isActive: true }, ...list];
  }, [currencies, org.baseCurrencyCode]);

  const ro = !canEdit;
  const tabLabel = (k: Tab) => t(`tabs.${k}` as 'tabs.profile');

  return (
    <form onSubmit={submit} noValidate aria-label={t('title')}>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canEdit ? (
            <>
              <Button type="button" variant="outline" size="sm" disabled={!isDirty || mutation.isPending} onClick={() => reset(toValues(org))}>
                {tc('actions.reset')}
              </Button>
              <Button type="submit" size="sm" disabled={!isDirty || mutation.isPending}>
                <Save className="h-4 w-4" aria-hidden="true" />
                {mutation.isPending ? t('saving') : tc('actions.save')}
              </Button>
            </>
          ) : null
        }
      />
      {ro ? <ReadOnlyNote /> : null}
      {serverError ? (
        <p role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          {serverError}
        </p>
      ) : null}

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <div className="overflow-x-auto pb-1">
          <TabsList aria-label={t('title')}>
            {TABS.map((k) => (
              <TabsTrigger key={k} value={k}>
                {tabLabel(k)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <fieldset disabled={ro} className="min-w-0">
          <TabsContent value="profile" forceMount className="data-[state=inactive]:hidden">
            <SectionCard title={t('sections.profile')} description={t('sections.profileHint')}>
              <FieldGrid>
                <Field id="org-name" label={t('fields.name')} required error={errors.name?.message}>{(a) => <Input {...a} {...register('name')} autoComplete="organization" />}</Field>
                <Field id="org-legal" label={t('fields.legalName')} error={errors.legalName?.message}>{(a) => <Input {...a} {...register('legalName')} />}</Field>
                <Field id="org-tax" label={t('fields.taxId')} error={errors.taxId?.message}>{(a) => <Input {...a} {...register('taxId')} />}</Field>
                <Field id="org-reg" label={t('fields.registrationNumber')} error={errors.registrationNumber?.message}>{(a) => <Input {...a} {...register('registrationNumber')} />}</Field>
                <Field id="org-email" label={tc('fields.email')} error={errors.email?.message}>{(a) => <Input {...a} type="email" {...register('email')} autoComplete="off" />}</Field>
                <Field id="org-phone" label={tc('fields.phone')} error={errors.phone?.message}>{(a) => <Input {...a} type="tel" {...register('phone')} autoComplete="off" />}</Field>
                <Field id="org-web" label={t('fields.website')} error={errors.website?.message} hint={t('hints.website')} className="sm:col-span-2">{(a) => <Input {...a} type="url" {...register('website')} placeholder="https://" />}</Field>
              </FieldGrid>
            </SectionCard>
          </TabsContent>

          <TabsContent value="address" forceMount className="data-[state=inactive]:hidden">
            <SectionCard title={t('sections.address')}>
              <FieldGrid>
                <Field id="org-a1" label={t('fields.addressLine1')} error={errors.addressLine1?.message} className="sm:col-span-2">{(a) => <Input {...a} {...register('addressLine1')} autoComplete="off" />}</Field>
                <Field id="org-a2" label={t('fields.addressLine2')} error={errors.addressLine2?.message} className="sm:col-span-2">{(a) => <Input {...a} {...register('addressLine2')} autoComplete="off" />}</Field>
                <Field id="org-city" label={t('fields.city')} error={errors.city?.message}>{(a) => <Input {...a} {...register('city')} />}</Field>
                <Field id="org-state" label={t('fields.state')} error={errors.state?.message}>{(a) => <Input {...a} {...register('state')} />}</Field>
                <Field id="org-postal" label={t('fields.postalCode')} error={errors.postalCode?.message}>{(a) => <Input {...a} {...register('postalCode')} />}</Field>
                <Field id="org-country" label={t('fields.country')} required error={errors.country?.message} hint={t('hints.country')}>{(a) => <Input {...a} {...register('country')} maxLength={2} className="uppercase" />}</Field>
              </FieldGrid>
            </SectionCard>
          </TabsContent>

          <TabsContent value="locale" forceMount className="data-[state=inactive]:hidden">
            <SectionCard title={t('sections.locale')} description={t('sections.localeHint')}>
              <FieldGrid>
                <Field id="org-tz" label={t('fields.timezone')} required error={errors.timezone?.message}>
                  {(a) => (
                    <Select {...a} {...register('timezone')}>
                      {zones.map((z) => (
                        <option key={z} value={z}>{z}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field id="org-cur" label={t('fields.baseCurrency')} required error={errors.baseCurrencyCode?.message} hint={t('hints.baseCurrency')}>
                  {(a) =>
                    currencies ? (
                      <Select {...a} {...register('baseCurrencyCode')} disabled={ro}>
                        {currencyOptions.map((c) => (
                          <option key={c.code} value={c.code}>{c.code} - {c.name}</option>
                        ))}
                      </Select>
                    ) : (
                      <Input {...a} value={baseCurrency} readOnly aria-readonly="true" className="font-mono" />
                    )
                  }
                </Field>
                <Field id="org-locale" label={t('fields.defaultLocale')} required error={errors.defaultLocale?.message}>
                  {(a) => (
                    <Select {...a} {...register('defaultLocale')}>
                      {LOCALES.map((l) => (
                        <option key={l} value={l}>{t(`locales.${l}`)}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field id="org-datefmt" label={t('fields.dateFormat')} required error={errors.dateFormat?.message}>
                  {(a) => (
                    <Select {...a} {...register('dateFormat')}>
                      {DATE_FORMATS.map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field id="org-fy" label={t('fields.fiscalYearStart')} required error={errors.fiscalYearStartMonth?.message} hint={t('hints.fiscalYear')}>
                  {(a) => (
                    <Select {...a} {...register('fiscalYearStartMonth')}>
                      {MONTHS.map((m) => (
                        <option key={m} value={m}>{t(`months.${m}` as 'months.1')}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field id="org-terms-days" label={t('fields.paymentTerms')} required error={errors.defaultPaymentTermsDays?.message} hint={t('hints.paymentTerms')}>
                  {(a) => <Input {...a} type="number" inputMode="numeric" min={0} max={365} {...register('defaultPaymentTermsDays')} />}
                </Field>
              </FieldGrid>
            </SectionCard>
          </TabsContent>

          <TabsContent value="invoice" forceMount className="data-[state=inactive]:hidden">
            <SectionCard title={t('sections.invoice')} description={t('sections.invoiceHint')}>
              <div className="grid gap-4">
                <Field id="org-footer" label={t('fields.invoiceFooter')} error={errors.invoiceFooter?.message} hint={t('hints.invoiceFooter')}>{(a) => <Textarea {...a} rows={3} {...register('invoiceFooter')} />}</Field>
                <Field id="org-inv-terms" label={t('fields.invoiceTerms')} error={errors.invoiceTerms?.message} hint={t('hints.invoiceTerms')}>{(a) => <Textarea {...a} rows={6} {...register('invoiceTerms')} />}</Field>
              </div>
            </SectionCard>
          </TabsContent>

          <TabsContent value="branding" forceMount className="data-[state=inactive]:hidden">
            <div className="grid gap-4">
              <SectionCard title={t('sections.branding')} description={t('sections.brandingHint')}>
                <div className="grid gap-4">
                  <Field id="org-logo" label={t('fields.logoUrl')} error={errors.logoUrl?.message} hint={t('hints.logoUrl')}>
                    {(a) => <Input {...a} type="url" {...register('logoUrl')} placeholder="https://" />}
                  </Field>
                  <div>
                    <p className="mb-1.5 text-sm font-medium">{t('logoPreview')}</p>
                    <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-border-strong bg-surface-sunken p-2">
                      {logoUrl && /^https?:\/\//i.test(logoUrl) && !logoBroken ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={logoUrl} alt={t('logoAlt')} className="max-h-16 max-w-full object-contain" onError={() => setLogoBroken(true)} />
                      ) : (
                        <span className="text-sm text-muted-foreground">{logoBroken ? t('logoBroken') : t('logoNone')}</span>
                      )}
                    </div>
                  </div>
                  <FieldGrid>
                    <div>
                      <ColorField id="org-primary" label={t('fields.brandPrimary')} value={primary} onChange={(v) => setValue('brandPrimaryHex', v, { shouldDirty: true, shouldValidate: true })} disabled={ro} error={errors.brandPrimaryHex?.message} hint={t('hints.brandPrimary')} />
                      {contrast(primary, true)}
                    </div>
                    <div>
                      <ColorField id="org-accent" label={t('fields.brandAccent')} value={accent} onChange={(v) => setValue('brandAccentHex', v, { shouldDirty: true, shouldValidate: true })} disabled={ro} error={errors.brandAccentHex?.message} hint={t('hints.brandAccent')} />
                      {contrast(accent, false)}
                    </div>
                  </FieldGrid>
                  {HEX.test(primary) ? (
                    <div className="rounded-lg border border-border p-3">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('brandPreview')}</p>
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="rounded-lg px-4 py-2 text-sm font-semibold" style={{ backgroundColor: primary, color: '#FFFFFF' }}>{t('brandPreviewButton')}</span>
                        {HEX.test(accent) ? <span className="h-8 w-8 rounded-full border border-border" style={{ backgroundColor: accent }} aria-hidden="true" /> : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              </SectionCard>

              <SectionCard title={t('sections.portal')} description={t('sections.portalHint')}>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <label htmlFor="org-portal" className="text-sm font-medium">{t('fields.portalEnabled')}</label>
                    <p id="org-portal-hint" className="mt-0.5 text-xs text-muted-foreground">{t('hints.portalEnabled')}</p>
                  </div>
                  <Switch id="org-portal" aria-describedby="org-portal-hint" checked={portalEnabled} disabled={ro} onCheckedChange={(v) => setValue('portalEnabled', v, { shouldDirty: true })} />
                </div>
                <div className="mt-4">
                  <p className="mb-1.5 text-sm font-medium">{t('portal.url')}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-lg border border-border bg-surface-sunken px-3 py-2 text-sm">{portalUrl}</code>
                    <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      {t('portal.copy')}
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <a href={portalUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                        {t('portal.open')}
                      </a>
                    </Button>
                  </div>
                  {!portalEnabled ? <p className="mt-2 text-xs text-muted-foreground">{t('portal.disabledNote')}</p> : null}
                </div>
              </SectionCard>
            </div>
          </TabsContent>
        </fieldset>
      </Tabs>
      <p className="sr-only" aria-live="polite">{mutation.isSuccess && !isDirty ? tc('toast.saved') : ''}</p>
    </form>
  );
}
