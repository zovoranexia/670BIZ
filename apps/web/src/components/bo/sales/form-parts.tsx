'use client';

import { useTranslations } from 'next-intl';
import { Field } from '@/components/ui/form';
import { Skeleton, useErrorMessage } from '@/components/bo';
import { ContactPicker, fieldErrors, type ContactLite } from './sales-shared';

export function ContactField({ id, value, onChange, error, disabled }: { id: string; value: ContactLite | null; onChange: (c: ContactLite | null) => void; error?: string; disabled?: boolean }) {
  const t = useTranslations('bo.sales');
  const tc = useTranslations('bo.common');
  return (
    <Field id={id} label={tc('fields.customer')} required error={error} hint={disabled ? undefined : t('picker.customerHint')}>
      {(aria) => <ContactPicker {...aria} value={value} onChange={onChange} placeholder={t('picker.customerPlaceholder')} disabled={disabled} invalid={!!error} />}
    </Field>
  );
}

/** Inline summary of a failed save: the translated headline plus any field messages the API returned. */
export function SaveError({ error }: { error: unknown }) {
  const message = useErrorMessage();
  if (!error) return null;
  const fields = Object.entries(fieldErrors(error));
  return (
    <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
      <p className="font-semibold">{message(error)}</p>
      {fields.length ? (
        <ul className="mt-1 list-disc pl-5">
          {fields.map(([k, v]) => (
            <li key={k}>
              {k}: {v}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function FormSkeleton() {
  const tc = useTranslations('bo.common');
  return (
    <div aria-busy="true" aria-label={tc('table.loading')} className="space-y-4">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
