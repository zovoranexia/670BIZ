'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Link, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { ErrorState, PageHeader, useApiMutation, useResource } from '@/components/bo';
import { ContactField, FormSkeleton, SaveError } from './form-parts';
import { emptyLine, LineItemsEditor, linesFromDoc, linesToPayload, validateLines, type LineState } from './line-items';
import { dateOnly, FREQUENCIES, SALES_RESOURCES, todayStr, useSalesOptions, type ContactLite, type DocLine } from './sales-shared';

interface RecurringDoc {
  id: string;
  name: string;
  status: string;
  contact: { id: string; name: string; email?: string | null };
  frequency: string;
  intervalCount: number;
  startDate: string;
  nextRunDate: string;
  endDate: string | null;
  maxOccurrences: number | null;
  daysUntilDue: number;
  autoSend: boolean;
  notes: string | null;
  terms: string | null;
  lines: DocLine[];
}

const intOrNull = (v: string): number | null => (v.trim() === '' ? null : /^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN);

/** Create or edit a recurring-invoice schedule. */
export function RecurringForm({ id }: { id?: string }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  const router = useRouter();
  const options = useSalesOptions();
  const doc = useResource<RecurringDoc>('recurring', id ? `/recurring-invoices/${id}` : null);
  const [name, setName] = useState('');
  const [contact, setContact] = useState<ContactLite | null>(null);
  const [frequency, setFrequency] = useState('MONTHLY');
  const [interval, setIntervalCount] = useState('1');
  const [startDate, setStartDate] = useState(todayStr());
  const [endDate, setEndDate] = useState('');
  const [maxOcc, setMaxOcc] = useState('');
  const [daysDue, setDaysDue] = useState('14');
  const [autoSend, setAutoSend] = useState(true);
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
      setName(d.name);
      setContact({ id: d.contact.id, name: d.contact.name, email: d.contact.email });
      setFrequency(d.frequency);
      setIntervalCount(String(d.intervalCount));
      setStartDate(dateOnly(d.nextRunDate));
      setEndDate(dateOnly(d.endDate));
      setMaxOcc(d.maxOccurrences ? String(d.maxOccurrences) : '');
      setDaysDue(String(d.daysUntilDue));
      setAutoSend(d.autoSend);
      setNotes(d.notes ?? '');
      setTerms(d.terms ?? '');
      setLines(linesFromDoc(d.lines));
    } else {
      setLines([emptyLine(options.data.taxRates.find((r) => r.isDefault)?.id ?? '')]);
      setTerms(options.data.terms ?? '');
      setDaysDue(String(options.data.defaultPaymentTermsDays));
    }
    seeded.current = true;
  }, [id, options.data, doc.data]);

  const save = useApiMutation<void, { id: string }>({
    resource: SALES_RESOURCES,
    silentError: true,
    mutationFn: () => {
      const common = { name: name.trim(), frequency, intervalCount: Number(interval), daysUntilDue: Number(daysDue), autoSend, notes: id ? notes.trim() : notes.trim() || undefined, terms: id ? terms.trim() : terms.trim() || undefined, lines: linesToPayload(lines, { unit: false }) };
      if (id) return api<{ id: string }>(`/recurring-invoices/${id}`, { method: 'PATCH', body: { ...common, nextRunDate: startDate, endDate: endDate || null, maxOccurrences: intOrNull(maxOcc) } });
      return api<{ id: string }>('/recurring-invoices', { method: 'POST', body: { ...common, contactId: contact!.id, startDate, endDate: endDate || undefined, maxOccurrences: intOrNull(maxOcc) ?? undefined } });
    },
    successMessage: tc('toast.saved'),
    onSuccess: (r) => router.push(`/app/sales/recurring/${r.id ?? id}`),
  });

  const submit = () => {
    const e = validateLines(lines, { required: tc('errors.required'), amount: tc('errors.invalidAmount'), quantity: t('form.errors.quantity'), percent: t('form.errors.percent') });
    if (!name.trim()) e.name = tc('errors.required');
    if (!id && !contact) e.contact = tc('errors.required');
    const n = Number(interval);
    if (!Number.isInteger(n) || n < 1 || n > 24) e.interval = t('recurring.errors.interval');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) e.start = tc('errors.invalidDate');
    if (endDate && (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate)) e.end = t('recurring.errors.endBeforeStart');
    const m = intOrNull(maxOcc);
    if (m !== null && (!Number.isInteger(m) || m < 1)) e.max = t('recurring.errors.max');
    const dd = Number(daysDue);
    if (!Number.isInteger(dd) || dd < 0 || dd > 365) e.days = t('recurring.errors.days');
    setErrors(e);
    if (!Object.keys(e).length) save.mutate();
  };

  if (id && doc.isError) return <ErrorState error={doc.error} onRetry={() => void doc.refetch()} />;
  if (options.isError) return <ErrorState error={options.error} onRetry={() => void options.refetch()} />;
  if (!options.data || (id && !doc.data) || !seeded.current) return <FormSkeleton />;
  const back = id ? `/app/sales/recurring/${id}` : '/app/sales/recurring';
  const busy = save.isPending;
  return (
    <form
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        submit();
      }}
    >
      <PageHeader
        title={id ? t('recurring.editTitle', { name: doc.data!.name }) : t('recurring.newTitle')}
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
            <CardTitle>{t('recurring.schedule')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field id="r-name" label={tc('fields.name')} required error={errors.name}>
              {(aria) => <Input {...aria} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <ContactField id="r-contact" value={contact} onChange={setContact} error={errors.contact} disabled={!!id} />
            <Field id="r-freq" label={t('recurring.frequency')} required>
              {(aria) => (
                <Select {...aria} value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                  {FREQUENCIES.map((f) => (
                    <option key={f} value={f}>
                      {t(`frequency.${f}` as 'frequency.MONTHLY')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="r-interval" label={t('recurring.interval')} required error={errors.interval} hint={t('recurring.intervalHint')}>
              {(aria) => <Input {...aria} inputMode="numeric" value={interval} onChange={(e) => setIntervalCount(e.target.value)} />}
            </Field>
            <Field id="r-start" label={id ? t('recurring.nextRun') : t('recurring.startDate')} required error={errors.start}>
              {(aria) => <Input {...aria} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />}
            </Field>
            <Field id="r-end" label={t('recurring.endDate')} optionalText={tc('fields.none')} error={errors.end}>
              {(aria) => <Input {...aria} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />}
            </Field>
            <Field id="r-max" label={t('recurring.maxOccurrences')} optionalText={tc('fields.none')} error={errors.max} hint={t('recurring.maxHint')}>
              {(aria) => <Input {...aria} inputMode="numeric" value={maxOcc} onChange={(e) => setMaxOcc(e.target.value)} />}
            </Field>
            <Field id="r-days" label={t('recurring.daysUntilDue')} required error={errors.days}>
              {(aria) => <Input {...aria} inputMode="numeric" value={daysDue} onChange={(e) => setDaysDue(e.target.value)} />}
            </Field>
            <div className="md:col-span-2">
              <label className="flex cursor-pointer items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={autoSend} onChange={(e) => setAutoSend(e.target.checked)} />
                <span>
                  <span className="font-medium">{t('recurring.autoSend')}</span>
                  <span className="block text-xs text-muted-foreground">{t('recurring.autoSendHint')}</span>
                </span>
              </label>
            </div>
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
            <Field id="r-notes" label={tc('fields.notes')} optionalText={tc('fields.none')}>
              {(aria) => <Textarea {...aria} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />}
            </Field>
            <Field id="r-terms" label={t('form.terms')} optionalText={tc('fields.none')}>
              {(aria) => <Textarea {...aria} value={terms} maxLength={2000} onChange={(e) => setTerms(e.target.value)} />}
            </Field>
          </CardContent>
        </Card>
        <SaveError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button asChild variant="ghost">
            <Link href={back}>{tc('actions.cancel')}</Link>
          </Button>
          <Button type="submit" disabled={busy}>
            {tc('actions.save')}
          </Button>
        </div>
      </div>
    </form>
  );
}
