'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { ErrorState, PageHeader, useApiMutation, useCan, useResource } from '@/components/bo';
import { ContactField, FormSkeleton, SaveError } from './form-parts';
import { emptyLine, LineItemsEditor, linesFromDoc, linesToPayload, validateLines, type LineState } from './line-items';
import { SALES_RESOURCES, useSalesOptions, type ContactLite, type DocLine } from './sales-shared';

interface InvoiceSrc {
  id: string;
  number: string;
  contact: { id: string; name: string; email?: string | null };
  lines: DocLine[];
}

/** New credit note, optionally prefilled from an invoice (`?invoiceId=`). Lines can be trimmed to credit only part of the invoice. */
export function CreditNoteForm() {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const invoiceId = useSearchParams().get('invoiceId') ?? undefined;
  const canIssue = useCan('credit_note:update');
  const options = useSalesOptions();
  const src = useResource<InvoiceSrc>('invoices', invoiceId ? `/invoices/${invoiceId}` : null);
  const [contact, setContact] = useState<ContactLite | null>(null);
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineState[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const seeded = useRef(false);

  useEffect(() => {
    if (seeded.current || !options.data) return;
    if (invoiceId) {
      if (!src.data) return;
      setContact({ id: src.data.contact.id, name: src.data.contact.name, email: src.data.contact.email });
      setLines(linesFromDoc(src.data.lines));
    } else setLines([emptyLine(options.data.taxRates.find((r) => r.isDefault)?.id ?? '')]);
    seeded.current = true;
  }, [invoiceId, options.data, src.data]);

  const save = useApiMutation<{ issue: boolean }, { id: string }>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: async ({ issue }) => {
      const cn = await api<{ id: string }>('/credit-notes', { method: 'POST', body: { contactId: contact!.id, invoiceId, reason: reason.trim() || undefined, lines: linesToPayload(lines, { unit: false }) } });
      if (issue) await api(`/credit-notes/${cn.id}/issue`, { method: 'POST' });
      return cn;
    },
    successMessage: (_r, v) => (v.issue ? t('credits.toast.issued') : tc('toast.saved')),
    onSuccess: (r) => router.push(`/app/sales/credit-notes/${r.id}`),
  });

  const submit = (issue: boolean) => {
    const e = validateLines(lines, { required: tc('errors.required'), amount: tc('errors.invalidAmount'), quantity: t('form.errors.quantity'), percent: t('form.errors.percent') });
    if (!contact) e.contact = tc('errors.required');
    setErrors(e);
    if (!Object.keys(e).length) save.mutate({ issue });
  };

  if (invoiceId && src.isError) return <ErrorState error={src.error} onRetry={() => void src.refetch()} />;
  if (options.isError) return <ErrorState error={options.error} onRetry={() => void options.refetch()} />;
  if (!options.data || (invoiceId && !src.data) || !seeded.current) return <FormSkeleton />;
  const busy = save.isPending;
  const back = invoiceId ? `/app/sales/invoices/${invoiceId}` : '/app/sales/credit-notes';
  return (
    <form
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        submit(false);
      }}
    >
      <PageHeader
        title={t('credits.newTitle')}
        subtitle={src.data ? t('credits.fromInvoice', { number: src.data.number }) : undefined}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={back}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              {tc('actions.back')}
            </Link>
          </Button>
        }
      />
      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle>{t('form.details')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <ContactField id="cn-contact" value={contact} onChange={setContact} error={errors.contact} disabled={!!invoiceId} />
            <Field id="cn-reason" label={t('credits.reason')} optionalText={tc('fields.none')}>
              {(aria) => <Textarea {...aria} className="min-h-[44px]" rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('credits.linesTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <LineItemsEditor lines={lines} onChange={setLines} taxRates={options.data.taxRates} currency={options.data.currencyCode} errors={errors} showDiscount={false} disabled={busy} />
          </CardContent>
        </Card>
        <SaveError error={save.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="ghost">
            <Link href={back}>{tc('actions.cancel')}</Link>
          </Button>
          <Button type="submit" variant="outline" disabled={busy}>
            {t('credits.saveDraft')}
          </Button>
          {canIssue ? (
            <Button type="button" disabled={busy} onClick={() => submit(true)}>
              {t('credits.saveAndIssue')}
            </Button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
