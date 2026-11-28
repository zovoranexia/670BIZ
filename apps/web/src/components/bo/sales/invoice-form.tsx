'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { ErrorState, PageHeader, useApiMutation, useCan, useResource } from '@/components/bo';
import { ContactField, FormSkeleton, SaveError } from './form-parts';
import { emptyLine, LineItemsEditor, linesFromDoc, linesToPayload, validateLines, type LineState } from './line-items';
import { parseScaled } from './money';
import { addDaysStr, dateOnly, todayStr, useSalesOptions, type ContactLite, type DocLine } from './sales-shared';
import { api } from '@/lib/http';

interface InvoiceDoc {
  id: string;
  number: string;
  status: string;
  contactId: string;
  contact: { id: string; name: string; email?: string | null };
  issueDate: string;
  dueDate: string;
  reference: string | null;
  notes: string | null;
  terms: string | null;
  shippingAmount: string;
  lines: DocLine[];
}

/** Create (no id) or edit a DRAFT invoice. Saves as draft, or saves and issues in one step. */
export function InvoiceForm({ id }: { id?: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const canSend = useCan('invoice:send');
  const options = useSalesOptions();
  const doc = useResource<InvoiceDoc>('invoices', id ? `/invoices/${id}` : null);

  const [contact, setContact] = useState<ContactLite | null>(null);
  const [issueDate, setIssueDate] = useState(todayStr());
  const [dueDate, setDueDate] = useState('');
  const [dueTouched, setDueTouched] = useState(false);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState('');
  const [shipping, setShipping] = useState('0');
  const [lines, setLines] = useState<LineState[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const seeded = useRef(false);

  // Seed the form once, as soon as everything it depends on has loaded.
  useEffect(() => {
    if (seeded.current || !options.data) return;
    if (id) {
      if (!doc.data) return;
      const d = doc.data;
      setContact({ id: d.contact.id, name: d.contact.name, email: d.contact.email });
      setIssueDate(dateOnly(d.issueDate));
      setDueDate(dateOnly(d.dueDate));
      setDueTouched(true);
      setReference(d.reference ?? '');
      setNotes(d.notes ?? '');
      setTerms(d.terms ?? '');
      setShipping(Number(d.shippingAmount) ? d.shippingAmount.replace(/0+$/, '').replace(/\.$/, '') : '0');
      setLines(linesFromDoc(d.lines));
    } else {
      const def = options.data.taxRates.find((r) => r.isDefault)?.id ?? '';
      setLines([emptyLine(def)]);
      setTerms(options.data.terms ?? '');
      setDueDate(addDaysStr(todayStr(), options.data.defaultPaymentTermsDays));
    }
    seeded.current = true;
  }, [id, options.data, doc.data]);

  const termsDays = contact?.paymentTermsDays ?? options.data?.defaultPaymentTermsDays ?? 14;
  useEffect(() => {
    if (!dueTouched && seeded.current && /^\d{4}-\d{2}-\d{2}$/.test(issueDate)) setDueDate(addDaysStr(issueDate, termsDays));
  }, [issueDate, termsDays, dueTouched]);

  const save = useApiMutation<{ issue: boolean }, { id: string }>({
    resource: ['invoices', 'sales-stats'],
    silentError: true,
    mutationFn: ({ issue }) => {
      const body = {
        // Documents are posted in the base currency: say so explicitly, otherwise the API defaults to the customer's own currency.
        ...(id ? {} : { contactId: contact!.id, currencyCode: options.data!.currencyCode }),
        issueDate,
        dueDate,
        reference: reference.trim(),
        notes: notes.trim(),
        terms: terms.trim(),
        shippingAmount: shipping.trim() || '0',
        lines: linesToPayload(lines),
        ...(id ? {} : { issue }),
      };
      if (!id) return api<{ id: string }>('/invoices', { method: 'POST', body: { ...body, reference: body.reference || undefined, notes: body.notes || undefined, terms: body.terms || undefined } });
      return api<{ id: string }>(`/invoices/${id}`, { method: 'PATCH', body }).then(async (r) => {
        if (issue) await api(`/invoices/${id}/send`, { method: 'POST' });
        return r;
      });
    },
    successMessage: (_r, v) => (v.issue ? t('invoices.toast.issued') : tc('toast.saved')),
    onSuccess: (r) => router.push(`/app/sales/invoices/${r.id ?? id}`),
  });

  const submit = (issue: boolean) => {
    const req = tc('errors.required');
    const e = validateLines(lines, { required: req, amount: tc('errors.invalidAmount'), quantity: t('form.errors.quantity'), percent: t('form.errors.percent') });
    if (!id && !contact) e.contact = req;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) e.issueDate = tc('errors.invalidDate');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) e.dueDate = tc('errors.invalidDate');
    else if (!e.issueDate && dueDate < issueDate) e.dueDate = t('form.errors.dueBeforeIssue');
    if (parseScaled(shipping || '0') === null) e.shipping = tc('errors.invalidAmount');
    setErrors(e);
    if (Object.keys(e).length) return;
    save.mutate({ issue });
  };

  if (id && doc.isError) return <ErrorState error={doc.error} onRetry={() => void doc.refetch()} />;
  if (options.isError) return <ErrorState error={options.error} onRetry={() => void options.refetch()} />;
  if (!options.data || (id && !doc.data) || !seeded.current) return <FormSkeleton />;
  if (id && doc.data && doc.data.status !== 'DRAFT') {
    return (
      <div>
        <PageHeader title={doc.data.number} />
        <p role="alert" className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm">
          {t('invoices.onlyDraftEditable')}{' '}
          <Link href={`/app/sales/invoices/${id}`} className="font-semibold underline">
            {tc('actions.back')}
          </Link>
        </p>
      </div>
    );
  }

  const busy = save.isPending;
  const back = id ? `/app/sales/invoices/${id}` : '/app/sales/invoices';
  return (
    <form
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        submit(false);
      }}
    >
      <PageHeader
        title={id ? t('invoices.editTitle', { number: doc.data!.number }) : t('invoices.newTitle')}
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
            <ContactField id="inv-contact" value={contact} onChange={setContact} error={errors.contact} disabled={!!id} />
            <Field id="inv-ref" label={tc('fields.reference')} optionalText={tc('fields.none')} hint={t('form.referenceHint')}>
              {(aria) => <Input {...aria} value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />}
            </Field>
            <Field id="inv-issue" label={t('form.issueDate')} required error={errors.issueDate}>
              {(aria) => <Input {...aria} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />}
            </Field>
            <Field id="inv-due" label={tc('fields.dueDate')} required error={errors.dueDate} hint={t('form.dueHint', { days: termsDays })}>
              {(aria) => (
                <Input
                  {...aria}
                  type="date"
                  value={dueDate}
                  onChange={(e) => {
                    setDueTouched(true);
                    setDueDate(e.target.value);
                  }}
                />
              )}
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('form.lines')}</CardTitle>
          </CardHeader>
          <CardContent>
            <LineItemsEditor lines={lines} onChange={setLines} taxRates={options.data.taxRates} currency={options.data.currencyCode} errors={errors} shipping={{ value: shipping, onChange: setShipping, error: errors.shipping }} disabled={busy} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('form.notesAndTerms')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field id="inv-notes" label={tc('fields.notes')} optionalText={tc('fields.none')} hint={t('form.notesHint')}>
              {(aria) => <Textarea {...aria} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />}
            </Field>
            <Field id="inv-terms" label={t('form.terms')} optionalText={tc('fields.none')}>
              {(aria) => <Textarea {...aria} value={terms} maxLength={2000} onChange={(e) => setTerms(e.target.value)} />}
            </Field>
          </CardContent>
        </Card>

        <SaveError error={save.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="ghost">
            <Link href={back}>{tc('actions.cancel')}</Link>
          </Button>
          <Button type="submit" variant="outline" disabled={busy}>
            {t('invoices.saveDraft')}
          </Button>
          {canSend ? (
            <Button type="button" disabled={busy} onClick={() => submit(true)}>
              {t('invoices.saveAndIssue')}
            </Button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
