'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { ErrorState, PageHeader, useApiMutation, useCan, useResource } from '@/components/bo';
import { ContactField, FormSkeleton, SaveError } from './form-parts';
import { emptyLine, LineItemsEditor, linesFromDoc, linesToPayload, validateLines, type LineState } from './line-items';
import { addDaysStr, dateOnly, SALES_RESOURCES, todayStr, useSalesOptions, type ContactLite, type DocLine } from './sales-shared';

interface QuoteDoc {
  id: string;
  number: string;
  status: string;
  contact: { id: string; name: string; email?: string | null };
  issueDate: string;
  expiryDate: string | null;
  reference: string | null;
  notes: string | null;
  terms: string | null;
  lines: DocLine[];
}

/** Create (no id) or edit a DRAFT quote. */
export function QuoteForm({ id }: { id?: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const canSend = useCan('quote:send');
  const options = useSalesOptions();
  const doc = useResource<QuoteDoc>('quotes', id ? `/quotes/${id}` : null);
  const [contact, setContact] = useState<ContactLite | null>(null);
  const [issueDate, setIssueDate] = useState(todayStr());
  const [expiryDate, setExpiryDate] = useState(addDaysStr(todayStr(), 30));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState('');
  const [lines, setLines] = useState<LineState[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const seeded = useRef(false);

  useEffect(() => {
    if (seeded.current || !options.data) return;
    if (id) {
      if (!doc.data) return;
      const d = doc.data;
      setContact({ id: d.contact.id, name: d.contact.name, email: d.contact.email });
      setIssueDate(dateOnly(d.issueDate));
      setExpiryDate(dateOnly(d.expiryDate));
      setReference(d.reference ?? '');
      setNotes(d.notes ?? '');
      setTerms(d.terms ?? '');
      setLines(linesFromDoc(d.lines));
    } else {
      setLines([emptyLine(options.data.taxRates.find((r) => r.isDefault)?.id ?? '')]);
      setTerms(options.data.terms ?? '');
    }
    seeded.current = true;
  }, [id, options.data, doc.data]);

  const save = useApiMutation<{ send: boolean }, { id: string }>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: async ({ send }) => {
      // On edit an emptied field must be sent as '' (undefined means "leave unchanged" in a PATCH).
      const text = (v: string) => (id ? v.trim() : v.trim() || undefined);
      const body = { issueDate, expiryDate: expiryDate || undefined, reference: text(reference), notes: text(notes), terms: text(terms), lines: linesToPayload(lines) };
      const saved = id ? await api<{ id: string }>(`/quotes/${id}`, { method: 'PATCH', body }) : await api<{ id: string }>('/quotes', { method: 'POST', body: { contactId: contact!.id, ...body } });
      if (send) await api(`/quotes/${saved.id}/send`, { method: 'POST' });
      return saved;
    },
    successMessage: (_r, v) => (v.send ? t('quotes.toast.sent') : tc('toast.saved')),
    onSuccess: (r) => router.push(`/app/sales/quotes/${r.id ?? id}`),
  });

  const submit = (send: boolean) => {
    const e = validateLines(lines, { required: tc('errors.required'), amount: tc('errors.invalidAmount'), quantity: t('form.errors.quantity'), percent: t('form.errors.percent') });
    if (!id && !contact) e.contact = tc('errors.required');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) e.issueDate = tc('errors.invalidDate');
    if (expiryDate && (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || expiryDate < issueDate)) e.expiryDate = t('quotes.errors.expiryBeforeIssue');
    setErrors(e);
    if (!Object.keys(e).length) save.mutate({ send });
  };

  if (id && doc.isError) return <ErrorState error={doc.error} onRetry={() => void doc.refetch()} />;
  if (options.isError) return <ErrorState error={options.error} onRetry={() => void options.refetch()} />;
  if (!options.data || (id && !doc.data) || !seeded.current) return <FormSkeleton />;
  if (id && doc.data && doc.data.status !== 'DRAFT') {
    return (
      <div>
        <PageHeader title={doc.data.number} />
        <p role="alert" className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm">
          {t('quotes.onlyDraftEditable')}{' '}
          <Link href={`/app/sales/quotes/${id}`} className="font-semibold underline">
            {tc('actions.back')}
          </Link>
        </p>
      </div>
    );
  }
  const busy = save.isPending;
  const back = id ? `/app/sales/quotes/${id}` : '/app/sales/quotes';
  return (
    <form
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        submit(false);
      }}
    >
      <PageHeader
        title={id ? t('quotes.editTitle', { number: doc.data!.number }) : t('quotes.newTitle')}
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
            <ContactField id="q-contact" value={contact} onChange={setContact} error={errors.contact} disabled={!!id} />
            <Field id="q-ref" label={tc('fields.reference')} optionalText={tc('fields.none')}>
              {(aria) => <Input {...aria} value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />}
            </Field>
            <Field id="q-issue" label={t('form.issueDate')} required error={errors.issueDate}>
              {(aria) => <Input {...aria} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />}
            </Field>
            <Field id="q-expiry" label={t('quotes.expiryDate')} error={errors.expiryDate} hint={t('quotes.expiryHint')}>
              {(aria) => <Input {...aria} type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />}
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('form.lines')}</CardTitle>
          </CardHeader>
          <CardContent>
            <LineItemsEditor lines={lines} onChange={setLines} taxRates={options.data.taxRates} currency={options.data.currencyCode} errors={errors} disabled={busy} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('form.notesAndTerms')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field id="q-notes" label={tc('fields.notes')} optionalText={tc('fields.none')}>
              {(aria) => <Textarea {...aria} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />}
            </Field>
            <Field id="q-terms" label={t('form.terms')} optionalText={tc('fields.none')}>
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
            {t('quotes.saveDraft')}
          </Button>
          {canSend ? (
            <Button type="button" disabled={busy} onClick={() => submit(true)}>
              {t('quotes.saveAndSend')}
            </Button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
