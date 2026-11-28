'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { GripVertical, Pencil, Plus, Trash2, UserCheck } from 'lucide-react';
import { DataTable, ErrorState, FormSheet, PageHeader, Skeleton, StatusBadge, useApiMutation, useCan, useConfirm, useList, useListState, useResource, type Column } from '@/components/bo';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/format';
import { EMPLOYMENT_TYPES } from './employee-form';
import { ConfigFormSheet, KeyVal, nz, Section, str, todayIso, toOptions, useDepartments, useEmployeeOptions, ymd, type FieldDef, type FormValues } from './hr-shared';

const STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
type Stage = (typeof STAGES)[number];
const OPENING_STATUSES = ['DRAFT', 'OPEN', 'ON_HOLD', 'CLOSED'] as const;

interface Opening {
  id: string;
  title: string;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  description: string | null;
  location: string | null;
  employmentType: string;
  status: string;
  openings: number;
  salaryMin: string | null;
  salaryMax: string | null;
  currencyCode: string | null;
  closesAt: string | null;
  hiringManagerId: string | null;
  applicationCount?: number;
}
interface Interview {
  id: string;
  interviewerId: string | null;
  interviewerName: string | null;
  scheduledAt: string;
  mode: string | null;
  feedback: string | null;
  score: number | null;
}
interface Application {
  id: string;
  jobOpeningId: string;
  jobOpening?: { id: string; title: string };
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  phone: string | null;
  coverLetter: string | null;
  source: string | null;
  stage: Stage;
  rating: number | null;
  rejectionReason: string | null;
  hiredEmployeeId: string | null;
  appliedAt: string;
  interviews?: Interview[];
}

export function RecruitmentView() {
  const t = useTranslations('bo.hr');
  return (
    <div>
      <PageHeader title={t('recruit.title')} subtitle={t('recruit.subtitle')} />
      <Tabs defaultValue="pipeline">
        <TabsList aria-label={t('recruit.title')}>
          <TabsTrigger value="pipeline">{t('recruit.pipeline')}</TabsTrigger>
          <TabsTrigger value="openings">{t('recruit.openings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="pipeline">
          <PipelinePanel />
        </TabsContent>
        <TabsContent value="openings">
          <OpeningsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ kanban
function PipelinePanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const canManage = useCan('recruitment:manage');
  const [openingId, setOpeningId] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [rejecting, setRejecting] = useState<Application | null>(null);
  const [hiring, setHiring] = useState<Application | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<Stage | null>(null);
  const [announce, setAnnounce] = useState('');
  const openings = useResource<{ items: Opening[] }>('hr-openings', '/hr/recruitment/openings?pageSize=100');
  const apps = useResource<{ items: Application[]; meta: { total: number } }>('hr-applications', `/hr/recruitment/applications?pageSize=100${openingId ? `&jobOpeningId=${openingId}` : ''}`, [openingId]);

  const move = useApiMutation<{ id: string; stage: Stage; rejectionReason?: string }>({
    resource: ['hr-applications', 'hr-openings'],
    mutationFn: ({ id, stage, rejectionReason }) => api(`/hr/recruitment/applications/${id}/stage`, { method: 'POST', body: { stage, rejectionReason } }),
    successMessage: (_r, v) => t('recruit.movedTo', { stage: t(`stage.${v.stage}`) }),
  });

  const byStage = useMemo(() => {
    const m = new Map<Stage, Application[]>(STAGES.map((s) => [s, []]));
    for (const a of apps.data?.items ?? []) m.get(a.stage)?.push(a);
    return m;
  }, [apps.data]);

  /** Shared by drag-and-drop and the keyboard "move to" select. */
  const requestMove = (a: Application, stage: Stage) => {
    if (!canManage || a.stage === stage) return;
    if (a.stage === 'HIRED') return setAnnounce(t('recruit.alreadyHired'));
    if (stage === 'HIRED') return setHiring(a);
    if (stage === 'REJECTED') return setRejecting(a);
    move.mutate({ id: a.id, stage });
    setAnnounce(t('recruit.movedTo', { stage: t(`stage.${stage}`) }));
  };

  if (apps.isError) return <ErrorState error={apps.error} onRetry={() => void apps.refetch()} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={t('recruit.opening')} className="h-9 w-64" value={openingId} onChange={(e) => setOpeningId(e.target.value)}>
          <option value="">{t('recruit.allOpenings')}</option>
          {(openings.data?.items ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
        </Select>
        {canManage ? (
          <Button size="sm" className="ml-auto" disabled={!(openings.data?.items.length)} onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('recruit.addCandidate')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{canManage ? t('recruit.dragHint') : t('recruit.readOnlyHint')}</p>
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      {!apps.data ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2" role="list" aria-label={t('recruit.pipeline')}>
          {STAGES.map((stage) => {
            const items = byStage.get(stage) ?? [];
            return (
              <section
                key={stage}
                role="listitem"
                aria-label={`${t(`stage.${stage}`)} (${items.length})`}
                onDragOver={(e) => {
                  if (dragId && canManage) {
                    e.preventDefault();
                    setOverStage(stage);
                  }
                }}
                onDragLeave={() => setOverStage((cur) => (cur === stage ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  const a = apps.data?.items.find((x) => x.id === dragId);
                  setOverStage(null);
                  setDragId(null);
                  if (a) requestMove(a, stage);
                }}
                className={`w-64 shrink-0 rounded-xl border bg-surface-sunken p-2 ${overStage === stage ? 'border-brand-primary ring-2 ring-ring' : 'border-border'}`}
              >
                <h3 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t(`stage.${stage}`)}
                  <span className="tabular rounded-full bg-surface px-2 py-0.5">{items.length}</span>
                </h3>
                <ul className="space-y-2">
                  {items.map((a) => (
                    <li
                      key={a.id}
                      draggable={canManage && a.stage !== 'HIRED'}
                      onDragStart={(e) => {
                        setDragId(a.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', a.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOverStage(null);
                      }}
                      className={`rounded-lg border border-border bg-surface p-2.5 text-sm shadow-sm ${dragId === a.id ? 'opacity-50' : ''}`}
                    >
                      <div className="flex items-start gap-1.5">
                        {canManage && a.stage !== 'HIRED' ? <GripVertical className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                        <div className="min-w-0 flex-1">
                          <button type="button" className="block max-w-full truncate text-left font-semibold hover:text-brand-primary hover:underline" onClick={() => setSelected(a.id)}>
                            {a.name}
                          </button>
                          <p className="truncate text-xs text-muted-foreground">{a.jobOpening?.title}</p>
                          {a.rating ? <p className="text-xs">{t('recruit.rating', { rating: a.rating })}</p> : null}
                        </div>
                      </div>
                      {canManage && a.stage !== 'HIRED' ? (
                        <label className="mt-2 block text-xs">
                          <span className="sr-only">{t('recruit.moveTo', { name: a.name })}</span>
                          <Select className="h-8 text-xs" value={a.stage} onChange={(e) => requestMove(a, e.target.value as Stage)} aria-label={t('recruit.moveTo', { name: a.name })}>
                            {STAGES.map((s) => (
                              <option key={s} value={s}>
                                {t(`stage.${s}`)}
                              </option>
                            ))}
                          </Select>
                        </label>
                      ) : null}
                    </li>
                  ))}
                  {items.length === 0 ? <li className="px-1 py-3 text-center text-xs text-muted-foreground">{t('recruit.emptyStage')}</li> : null}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      <span className="sr-only">{tc('table.loading')}</span>

      <CandidateSheet id={selected} onClose={() => setSelected(null)} onReject={setRejecting} onHire={setHiring} />
      <ApplicationFormSheet open={adding} onOpenChange={setAdding} defaultOpening={openingId} />
      <ConfigFormSheet
        open={rejecting !== null}
        onOpenChange={(o) => !o && setRejecting(null)}
        formId="reject-candidate-form"
        title={t('recruit.rejectTitle')}
        description={rejecting?.name}
        submitLabel={tc('actions.reject')}
        fields={[{ name: 'reason', label: t('recruit.rejectionReason'), type: 'textarea', required: true, maxLength: 500 }]}
        initial={{ reason: '' }}
        onSubmit={(v) => move.mutateAsync({ id: rejecting!.id, stage: 'REJECTED', rejectionReason: str(v.reason).trim() })}
      />
      <HireSheet application={hiring} onClose={() => setHiring(null)} onHired={() => setSelected(null)} />
    </div>
  );
}

function ApplicationFormSheet({ open, onOpenChange, defaultOpening }: { open: boolean; onOpenChange: (o: boolean) => void; defaultOpening: string }) {
  const t = useTranslations('bo.hr');
  const openings = useResource<{ items: Opening[] }>('hr-openings', open ? '/hr/recruitment/openings?pageSize=100' : null);
  const save = useApiMutation<Record<string, unknown>>({ resource: ['hr-applications', 'hr-openings'], silentError: true, successMessage: t('recruit.candidateAdded'), mutationFn: (body) => api('/hr/recruitment/applications', { method: 'POST', body }) });
  const fields: FieldDef[] = [
    { name: 'jobOpeningId', label: t('recruit.opening'), type: 'select', required: true, wide: true, options: (openings.data?.items ?? []).filter((o) => o.status !== 'CLOSED').map((o) => ({ value: o.id, label: o.title })) },
    { name: 'firstName', label: t('f.firstName'), required: true, maxLength: 100 },
    { name: 'lastName', label: t('f.lastName'), required: true, maxLength: 100 },
    { name: 'email', label: t('f.email'), type: 'email', required: true },
    { name: 'phone', label: t('f.phone') },
    { name: 'source', label: t('recruit.source') },
    { name: 'rating', label: t('recruit.ratingLabel'), type: 'select', options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) })), emptyLabel: '-' },
    { name: 'coverLetter', label: t('recruit.coverLetter'), type: 'textarea' },
  ];
  return (
    <ConfigFormSheet
      open={open}
      onOpenChange={onOpenChange}
      formId="application-form"
      width="lg"
      title={t('recruit.addCandidate')}
      fields={fields}
      initial={{ jobOpeningId: defaultOpening, firstName: '', lastName: '', email: '', phone: '', source: '', rating: '', coverLetter: '' }}
      onSubmit={(v) => save.mutateAsync({ jobOpeningId: v.jobOpeningId, firstName: str(v.firstName).trim(), lastName: str(v.lastName).trim(), email: str(v.email).trim(), phone: nz(v.phone), source: nz(v.source), rating: v.rating ? Number(v.rating) : null, coverLetter: nz(v.coverLetter) })}
    />
  );
}

function HireSheet({ application, onClose, onHired }: { application: Application | null; onClose: () => void; onHired: () => void }) {
  const t = useTranslations('bo.hr');
  const canComp = useCan('employee:read_compensation');
  const canCreate = useCan('employee:create');
  const departments = useDepartments();
  const people = useEmployeeOptions();
  const hire = useApiMutation<{ id: string; body: Record<string, unknown> }, { alreadyHired: boolean; employee: { id: string } }>({
    resource: ['hr-applications', 'hr-openings', 'hr-employees', 'hr-options'],
    silentError: true,
    successMessage: (r) => (r.alreadyHired ? t('recruit.alreadyHiredToast') : t('recruit.hiredToast')),
    mutationFn: ({ id, body }) => api(`/hr/recruitment/applications/${id}/hire`, { method: 'POST', body }),
    onSuccess: onHired,
  });
  const fields: FieldDef[] = [
    { name: 'hireDate', label: t('f.hireDate'), type: 'date', required: true },
    { name: 'jobTitle', label: t('f.jobTitle') },
    { name: 'departmentId', label: t('f.department'), type: 'select', options: toOptions(departments.data), emptyLabel: t('recruit.fromOpening') },
    { name: 'managerId', label: t('f.manager'), type: 'select', options: (people.data ?? []).map((p) => ({ value: p.id, label: p.name })), emptyLabel: t('recruit.fromOpening') },
    { name: 'employmentType', label: t('f.employmentType'), type: 'select', options: EMPLOYMENT_TYPES.map((v) => ({ value: v, label: t(`employmentType.${v}`) })), emptyLabel: t('recruit.fromOpening') },
    ...(canComp ? ([{ name: 'baseSalary', label: t('f.baseSalary'), type: 'money' }] as FieldDef[]) : []),
  ];
  return (
    <ConfigFormSheet
      open={application !== null}
      onOpenChange={(o) => !o && onClose()}
      formId="hire-form"
      title={t('recruit.hireTitle')}
      description={canCreate ? t('recruit.hireHint', { name: application?.name ?? '' }) : t('recruit.hireNoPermission')}
      submitLabel={t('recruit.hire')}
      fields={fields}
      initial={{ hireDate: todayIso(), jobTitle: application?.jobOpening?.title ?? '', departmentId: '', managerId: '', employmentType: '', baseSalary: '' }}
      onSubmit={(v) =>
        hire.mutateAsync({ id: application!.id, body: { hireDate: v.hireDate, jobTitle: nz(v.jobTitle) ?? undefined, departmentId: nz(v.departmentId) ?? undefined, managerId: nz(v.managerId) ?? undefined, employmentType: nz(v.employmentType) ?? undefined, ...(canComp && nz(v.baseSalary) ? { baseSalary: str(v.baseSalary).trim() } : {}) } })
      }
    />
  );
}

// ------------------------------------------------------------------ candidate detail + interviews
function CandidateSheet({ id, onClose, onReject, onHire }: { id: string | null; onClose: () => void; onReject: (a: Application) => void; onHire: (a: Application) => void }) {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('recruitment:manage');
  const people = useEmployeeOptions();
  const q = useResource<Application>('hr-applications', id ? `/hr/recruitment/applications/${id}` : null);
  const [interview, setInterview] = useState<Interview | 'new' | null>(null);
  const a = q.data;

  const saveInterview = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-applications'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id: iid, body }) => (iid ? api(`/hr/recruitment/interviews/${iid}`, { method: 'PATCH', body }) : api(`/hr/recruitment/applications/${id}/interviews`, { method: 'POST', body })),
  });
  const removeInterview = useApiMutation<string>({ resource: ['hr-applications'], successMessage: tc('toast.deleted'), mutationFn: (iid) => api(`/hr/recruitment/interviews/${iid}`, { method: 'DELETE' }) });
  const removeApp = useApiMutation<void>({ resource: ['hr-applications', 'hr-openings'], successMessage: tc('toast.deleted'), mutationFn: () => api(`/hr/recruitment/applications/${id}`, { method: 'DELETE' }), onSuccess: onClose });

  const current = interview && interview !== 'new' ? interview : null;
  const localDt = (iso: string) => {
    const d = new Date(iso);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  };
  const ivFields: FieldDef[] = [
    { name: 'scheduledAt', label: t('recruit.scheduledAt'), type: 'datetime', required: true },
    { name: 'interviewerId', label: t('recruit.interviewer'), type: 'select', options: (people.data ?? []).map((p) => ({ value: p.id, label: p.name })), emptyLabel: tc('fields.none') },
    { name: 'mode', label: t('recruit.mode'), placeholder: t('recruit.modePlaceholder') },
    ...(current ? ([{ name: 'score', label: t('recruit.score'), type: 'select', options: Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })), emptyLabel: '-' }, { name: 'feedback', label: t('recruit.feedback'), type: 'textarea' }] as FieldDef[]) : []),
  ];
  const ivInitial: FormValues = { scheduledAt: current ? localDt(current.scheduledAt) : localDt(new Date(Date.now() + 86_400_000).toISOString()), interviewerId: current?.interviewerId ?? '', mode: current?.mode ?? '', score: current?.score ? String(current.score) : '', feedback: current?.feedback ?? '' };

  return (
    <>
      <FormSheet
        open={id !== null}
        onOpenChange={(o) => !o && onClose()}
        width="lg"
        title={a ? a.name : t('recruit.candidate')}
        description={a?.jobOpening?.title}
        footer={
          a && canManage ? (
            <>
              {a.stage !== 'HIRED' ? (
                <Button variant="outline" className="text-danger" onClick={async () => (await confirm({ danger: true, body: t('recruit.deleteCandidateBody', { name: a.name }) })) && removeApp.mutate()}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  {tc('actions.delete')}
                </Button>
              ) : null}
              {a.stage !== 'HIRED' && a.stage !== 'REJECTED' && a.stage !== 'WITHDRAWN' ? (
                <>
                  <Button variant="outline" onClick={() => onReject(a)}>
                    {tc('actions.reject')}
                  </Button>
                  <Button onClick={() => onHire(a)}>
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                    {t('recruit.hire')}
                  </Button>
                </>
              ) : null}
            </>
          ) : undefined
        }
      >
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !a ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={a.stage === 'HIRED' ? 'APPROVED' : a.stage === 'REJECTED' ? 'REJECTED' : 'PENDING'} label={t(`stage.${a.stage}`)} />
              {a.hiredEmployeeId ? (
                <Link href={`/app/hr/employees/${a.hiredEmployeeId}`} className="text-sm font-semibold text-brand-primary hover:underline">
                  {t('recruit.viewEmployee')}
                </Link>
              ) : null}
            </div>
            <dl>
              <KeyVal label={t('f.email')}>{a.email}</KeyVal>
              <KeyVal label={t('f.phone')}>{a.phone}</KeyVal>
              <KeyVal label={t('recruit.source')}>{a.source}</KeyVal>
              <KeyVal label={t('recruit.ratingLabel')}>{a.rating ? `${a.rating}/5` : null}</KeyVal>
              <KeyVal label={t('recruit.applied')}>{formatDate(a.appliedAt, locale)}</KeyVal>
              {a.rejectionReason ? <KeyVal label={t('recruit.rejectionReason')}>{a.rejectionReason}</KeyVal> : null}
            </dl>
            {a.coverLetter ? <p className="whitespace-pre-wrap rounded-lg bg-surface-sunken p-3 text-sm">{a.coverLetter}</p> : null}
            <Section
              title={t('recruit.interviews')}
              actions={
                canManage ? (
                  <Button size="sm" variant="outline" onClick={() => setInterview('new')}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    {t('recruit.schedule')}
                  </Button>
                ) : null
              }
            >
              {(a.interviews ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('recruit.noInterviews')}</p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {a.interviews!.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                      <div>
                        <p className="font-semibold">{formatDateTime(i.scheduledAt, locale)}</p>
                        <p className="text-muted-foreground">{[i.interviewerName, i.mode].filter(Boolean).join(' · ')}</p>
                        {i.score ? <p>{t('recruit.scoreLine', { score: i.score })}</p> : null}
                        {i.feedback ? <p className="mt-1 whitespace-pre-wrap">{i.feedback}</p> : null}
                      </div>
                      {canManage ? (
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${formatDateTime(i.scheduledAt, locale)}`} onClick={() => setInterview(i)}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button variant="ghost" size="icon" aria-label={`${tc('actions.delete')}: ${formatDateTime(i.scheduledAt, locale)}`} onClick={() => removeInterview.mutate(i.id)}>
                            <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        )}
      </FormSheet>
      <ConfigFormSheet
        open={interview !== null}
        onOpenChange={(o) => !o && setInterview(null)}
        formId="interview-form"
        title={current ? t('recruit.interviewFeedback') : t('recruit.schedule')}
        fields={ivFields}
        initial={ivInitial}
        onSubmit={(v) => {
          const body: Record<string, unknown> = { scheduledAt: new Date(str(v.scheduledAt)).toISOString(), interviewerId: nz(v.interviewerId), mode: nz(v.mode) };
          if (current) {
            body.score = v.score ? Number(v.score) : null;
            body.feedback = nz(v.feedback);
          }
          return saveInterview.mutateAsync({ id: current?.id, body });
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------ openings
function OpeningsPanel() {
  const t = useTranslations('bo.hr');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const confirm = useConfirm();
  const canManage = useCan('recruitment:manage');
  const ls = useListState({ status: '' });
  const list = useList<Opening>('hr-openings', '/hr/recruitment/openings', ls.params);
  const departments = useDepartments();
  const people = useEmployeeOptions();
  const [editing, setEditing] = useState<Opening | 'new' | null>(null);
  const save = useApiMutation<{ id?: string; body: Record<string, unknown> }>({
    resource: ['hr-openings'],
    silentError: true,
    successMessage: tc('toast.saved'),
    mutationFn: ({ id, body }) => (id ? api(`/hr/recruitment/openings/${id}`, { method: 'PATCH', body }) : api('/hr/recruitment/openings', { method: 'POST', body })),
  });
  const remove = useApiMutation<string>({ resource: ['hr-openings', 'hr-applications'], successMessage: tc('toast.deleted'), mutationFn: (id) => api(`/hr/recruitment/openings/${id}`, { method: 'DELETE' }) });
  const current = editing && editing !== 'new' ? editing : null;

  const fields: FieldDef[] = [
    { name: 'title', label: t('recruit.jobTitle'), required: true, maxLength: 200, wide: true },
    { name: 'departmentId', label: t('f.department'), type: 'select', options: toOptions(departments.data), emptyLabel: tc('fields.none') },
    { name: 'hiringManagerId', label: t('recruit.hiringManager'), type: 'select', options: (people.data ?? []).map((p) => ({ value: p.id, label: p.name })), emptyLabel: tc('fields.none') },
    { name: 'location', label: t('recruit.location') },
    { name: 'employmentType', label: t('f.employmentType'), type: 'select', required: true, options: EMPLOYMENT_TYPES.map((v) => ({ value: v, label: t(`employmentType.${v}`) })) },
    { name: 'status', label: t('f.status'), type: 'select', required: true, options: OPENING_STATUSES.map((v) => ({ value: v, label: t(`openingStatus.${v}`) })) },
    { name: 'openings', label: t('recruit.positions'), type: 'number' },
    { name: 'closesAt', label: t('recruit.closesAt'), type: 'date' },
    { name: 'salaryMin', label: t('recruit.salaryMin'), type: 'money' },
    { name: 'salaryMax', label: t('recruit.salaryMax'), type: 'money' },
    { name: 'currencyCode', label: t('f.currency'), maxLength: 3 },
    { name: 'description', label: tc('fields.description'), type: 'textarea' },
  ];
  const initial: FormValues = {
    title: current?.title ?? '',
    departmentId: current?.departmentId ?? '',
    hiringManagerId: current?.hiringManagerId ?? '',
    location: current?.location ?? '',
    employmentType: current?.employmentType ?? 'FULL_TIME',
    status: current?.status ?? 'DRAFT',
    openings: String(current?.openings ?? 1),
    closesAt: ymd(current?.closesAt),
    salaryMin: current?.salaryMin ? current.salaryMin.replace(/\.?0+$/, '') : '',
    salaryMax: current?.salaryMax ? current.salaryMax.replace(/\.?0+$/, '') : '',
    currencyCode: current?.currencyCode ?? '',
    description: current?.description ?? '',
  };
  const cols: Column<Opening>[] = [
    { key: 'title', header: t('recruit.jobTitle'), cell: (o) => <span className="font-semibold">{o.title}</span> },
    { key: 'department', header: t('f.department'), cell: (o) => o.department?.name ?? '-', hideBelow: 'md' },
    { key: 'location', header: t('recruit.location'), cell: (o) => o.location ?? '-', hideBelow: 'lg' },
    { key: 'closes', header: t('recruit.closesAt'), cell: (o) => (o.closesAt ? formatDate(o.closesAt, locale) : '-'), hideBelow: 'lg' },
    { key: 'apps', header: t('recruit.candidates'), align: 'right', cell: (o) => <span className="tabular">{o.applicationCount ?? 0}</span> },
    { key: 'status', header: t('f.status'), cell: (o) => <StatusBadge status={o.status} label={t(`openingStatus.${o.status as 'OPEN'}`)} /> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right',
            cell: (o: Opening) => (
              <div className="flex justify-end gap-1">
                <Button variant="ghost" size="icon" aria-label={`${tc('actions.edit')}: ${o.title}`} onClick={() => setEditing(o)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${tc('actions.delete')}: ${o.title}`}
                  onClick={async () => {
                    if (await confirm({ danger: true, body: t('recruit.deleteOpeningBody', { name: o.title }) })) remove.mutate(o.id);
                  }}
                >
                  <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                </Button>
              </div>
            ),
          } as Column<Opening>,
        ]
      : []),
  ];

  return (
    <>
      <DataTable
        caption={t('recruit.openings')}
        columns={cols}
        data={list.data}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error}
        onRetry={() => void list.refetch()}
        rowKey={(o) => o.id}
        onPage={ls.setPage}
        onPageSize={ls.setPageSize}
        search={ls.search}
        onSearch={ls.setSearch}
        emptyTitle={t('recruit.noOpenings')}
        emptyBody={t('recruit.noOpeningsBody')}
        toolbar={
          <>
            <Select aria-label={t('f.status')} className="h-9 w-44" value={String(ls.filters.status)} onChange={(e) => ls.setFilters({ status: e.target.value })}>
              <option value="">{t('filters.allStatuses')}</option>
              {OPENING_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`openingStatus.${s}`)}
                </option>
              ))}
            </Select>
            {canManage ? (
              <Button size="sm" className="ml-auto" onClick={() => setEditing('new')}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('recruit.newOpening')}
              </Button>
            ) : null}
          </>
        }
      />
      <ConfigFormSheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        formId="opening-form"
        width="lg"
        title={current ? t('recruit.editOpening') : t('recruit.newOpening')}
        fields={fields}
        initial={initial}
        onSubmit={(v) =>
          save.mutateAsync({
            id: current?.id,
            body: { title: str(v.title).trim(), departmentId: nz(v.departmentId), hiringManagerId: nz(v.hiringManagerId), location: nz(v.location), employmentType: v.employmentType, status: v.status, openings: Number(v.openings) || 1, closesAt: nz(v.closesAt), salaryMin: nz(v.salaryMin), salaryMax: nz(v.salaryMax), currencyCode: nz(v.currencyCode)?.toUpperCase() ?? null, description: nz(v.description) },
          })
        }
      />
    </>
  );
}
