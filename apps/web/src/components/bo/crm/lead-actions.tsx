'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { FormSheet, useApiMutation, useCan, useConfirm, useResource } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import type { Contact, Lead, Stage } from './crm-shared';

export function useStages(enabled = true) {
  const q = useResource<Stage[]>('lead-stages', enabled ? '/crm/lead-stages' : null);
  return { stages: q.data ?? [], ...q };
}

// ------------------------------------------------------------------------------------------------ mark lost
export function LostSheet({ lead, open, onOpenChange, onDone }: { lead: Pick<Lead, 'id' | 'name'> | null; open: boolean; onOpenChange: (o: boolean) => void; onDone?: () => void }) {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setReason('');
      setTouched(false);
    }
  }, [open]);
  const mutation = useApiMutation<string>({
    resource: ['leads', 'lead-stages'],
    successMessage: t('lost.done'),
    mutationFn: (r) => api(`/crm/leads/${lead!.id}/lost`, { method: 'POST', body: { reason: r } }),
    onSuccess: () => {
      onOpenChange(false);
      onDone?.();
    },
  });
  const invalid = reason.trim() === '';
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('lost.title', { name: lead?.name ?? '' })}
      description={t('lost.description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={mutation.isPending}
            onClick={() => {
              setTouched(true);
              if (!invalid) mutation.mutate(reason.trim());
            }}
          >
            {t('lost.confirm')}
          </Button>
        </>
      }
    >
      <Field id="lost-reason" label={t('lost.reason')} required error={touched && invalid ? tc('errors.required') : undefined}>
        {(a) => <Textarea {...a} rows={4} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
      </Field>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ convert
export function ConvertSheet({
  lead,
  open,
  onOpenChange,
  onDone,
}: {
  lead: Pick<Lead, 'id' | 'name' | 'company' | 'email'> | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: (r: { contact: Contact; linkedExisting: boolean }) => void;
}) {
  const t = useTranslations('bo.crm.leads');
  const tc = useTranslations('bo.common');
  const [type, setType] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (open) {
      setType('');
      setNote('');
    }
  }, [open]);
  const mutation = useApiMutation<void, { contact: Contact; linkedExisting: boolean }>({
    resource: ['leads', 'contacts', 'lead-stages'],
    mutationFn: () => api(`/crm/leads/${lead!.id}/convert`, { method: 'POST', body: { ...(type ? { type } : {}), ...(note.trim() ? { note: note.trim() } : {}) } }),
    successMessage: (r) => (r.linkedExisting ? t('convert.linked') : t('convert.created')),
    onSuccess: (r) => {
      onOpenChange(false);
      onDone(r);
    },
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('convert.title', { name: lead?.name ?? '' })}
      description={t('convert.description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('actions.cancel')}
          </Button>
          <Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
            {t('convert.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="rounded-lg bg-surface-sunken px-3 py-2 text-sm">{lead?.email ? t('convert.matchHint', { email: lead.email }) : t('convert.noEmailHint')}</p>
        <Field id="cv-type" label={t('convert.type')}>
          {(a) => (
            <Select {...a} value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">{lead?.company ? t('convert.autoCompany') : t('convert.autoPerson')}</option>
              <option value="COMPANY">{t('convert.company')}</option>
              <option value="PERSON">{t('convert.person')}</option>
            </Select>
          )}
        </Field>
        <Field id="cv-note" label={t('convert.note')} optionalText={tc('fields.none')}>
          {(a) => <Textarea {...a} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </div>
    </FormSheet>
  );
}

// ------------------------------------------------------------------------------------------------ stage management
export function StageManagerSheet({ open, onOpenChange, stages }: { open: boolean; onOpenChange: (o: boolean) => void; stages: Stage[] }) {
  const t = useTranslations('bo.crm.leads.stages');
  const tc = useTranslations('bo.common');
  const confirm = useConfirm();
  const canDelete = useCan('lead:delete');
  const [name, setName] = useState('');
  const [type, setType] = useState<Stage['type']>('OPEN');
  const [probability, setProbability] = useState('20');

  const reorder = useApiMutation<string[]>({ resource: ['lead-stages', 'leads'], mutationFn: (ids) => api('/crm/lead-stages/reorder', { method: 'POST', body: { ids } }) });
  const add = useApiMutation<Record<string, unknown>>({
    resource: ['lead-stages', 'leads'],
    successMessage: tc('toast.created'),
    mutationFn: (body) => api('/crm/lead-stages', { method: 'POST', body }),
    onSuccess: () => setName(''),
  });
  const remove = useApiMutation<string>({ resource: ['lead-stages', 'leads'], successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/crm/lead-stages/${id}`, { method: 'DELETE' }) });

  const move = (index: number, dir: -1 | 1) => {
    const ids = stages.map((s) => s.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    reorder.mutate(ids);
  };

  return (
    <FormSheet open={open} onOpenChange={onOpenChange} width="lg" title={t('title')} description={t('description')} footer={<Button variant="outline" onClick={() => onOpenChange(false)}>{tc('actions.close')}</Button>}>
      <ul className="space-y-3">
        {stages.map((s, i) => (
          <StageRow
            key={s.id + s.name + s.type + s.probability + (s.color ?? '')}
            stage={s}
            first={i === 0}
            last={i === stages.length - 1}
            canDelete={canDelete}
            onUp={() => move(i, -1)}
            onDown={() => move(i, 1)}
            onDelete={async () => {
              if (await confirm({ danger: true, body: t('deleteBody', { name: s.name }) })) remove.mutate(s.id);
            }}
          />
        ))}
      </ul>

      <form
        className="mt-6 space-y-3 rounded-xl border border-dashed border-border-strong p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          add.mutate({ name: name.trim(), type, probability: type === 'OPEN' ? Number(probability) || 0 : undefined });
        }}
      >
        <h3 className="text-sm font-semibold">{t('addTitle')}</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="ns-name" label={t('name')} className="sm:col-span-3">
            {(a) => <Input {...a} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}
          </Field>
          <Field id="ns-type" label={t('type')}>
            {(a) => (
              <Select {...a} value={type} onChange={(e) => setType(e.target.value as Stage['type'])}>
                {(['OPEN', 'WON', 'LOST'] as const).map((x) => (
                  <option key={x} value={x}>
                    {t(`types.${x}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="ns-prob" label={t('probability')}>
            {(a) => <Input {...a} inputMode="numeric" disabled={type !== 'OPEN'} value={type === 'WON' ? '100' : type === 'LOST' ? '0' : probability} onChange={(e) => setProbability(e.target.value.replace(/\D/g, '').slice(0, 3))} />}
          </Field>
          <div className="flex items-end">
            <Button type="submit" disabled={add.isPending || !name.trim()} className="w-full">
              <Plus className="h-4 w-4" aria-hidden="true" />
              {tc('actions.add')}
            </Button>
          </div>
        </div>
      </form>
    </FormSheet>
  );
}

function StageRow({ stage, first, last, canDelete, onUp, onDown, onDelete }: { stage: Stage; first: boolean; last: boolean; canDelete: boolean; onUp: () => void; onDown: () => void; onDelete: () => void }) {
  const t = useTranslations('bo.crm.leads.stages');
  const tc = useTranslations('bo.common');
  const [name, setName] = useState(stage.name);
  const [type, setType] = useState(stage.type);
  const [probability, setProbability] = useState(String(stage.probability));
  const [color, setColor] = useState(stage.color ?? '');
  const prob = type === 'WON' ? 100 : type === 'LOST' ? 0 : Math.min(100, Number(probability) || 0);
  const dirty = name.trim() !== stage.name || type !== stage.type || prob !== stage.probability || (color || null) !== stage.color;
  const save = useApiMutation<Record<string, unknown>>({ resource: ['lead-stages', 'leads'], successMessage: tc('toast.saved'), mutationFn: (body) => api(`/crm/lead-stages/${stage.id}`, { method: 'PATCH', body }) });
  const hex = /^#[0-9a-fA-F]{6}$/.test(color);
  return (
    <li className="rounded-xl border border-border bg-surface p-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem_6rem]">
        <Field id={`st-name-${stage.id}`} label={t('name')}>
          {(a) => <Input {...a} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="h-10" />}
        </Field>
        <Field id={`st-type-${stage.id}`} label={t('type')}>
          {(a) => (
            <Select {...a} value={type} onChange={(e) => setType(e.target.value as Stage['type'])} className="h-10">
              {(['OPEN', 'WON', 'LOST'] as const).map((x) => (
                <option key={x} value={x}>
                  {t(`types.${x}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id={`st-prob-${stage.id}`} label={t('probability')}>
          {(a) => <Input {...a} inputMode="numeric" disabled={type !== 'OPEN'} value={type === 'OPEN' ? probability : String(prob)} onChange={(e) => setProbability(e.target.value.replace(/\D/g, '').slice(0, 3))} className="h-10" />}
        </Field>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor={`st-color-${stage.id}`} className="text-xs text-muted-foreground">
            {t('color')}
          </label>
          <input id={`st-color-${stage.id}`} type="color" value={hex ? color : '#64748b'} onChange={(e) => setColor(e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border-strong bg-surface p-0.5" />
          {color ? (
            <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setColor('')}>
              {tc('actions.clear')}
            </button>
          ) : null}
          <span className="text-xs text-muted-foreground">{t('leadCount', { count: stage._count?.leads ?? 0 })}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('moveUp', { name: stage.name })} disabled={first} onClick={onUp}>
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('moveDown', { name: stage.name })} disabled={last} onClick={onDown}>
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
          </Button>
          {canDelete ? (
            <Button variant="ghost" size="icon" className="h-8 w-8 text-danger" aria-label={t('delete', { name: stage.name })} onClick={onDelete}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          <Button size="sm" disabled={!dirty || !name.trim() || save.isPending} onClick={() => save.mutate({ name: name.trim(), type, probability: prob, color: color || null })}>
            {tc('actions.save')}
          </Button>
        </div>
      </div>
    </li>
  );
}
