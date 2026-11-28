'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Trash2 } from 'lucide-react';
import { z } from 'zod';
import { boKey, ErrorState, FormSheet, Skeleton, useApiMutation, useCan, useConfirm, useErrorMessage, useResource } from '@/components/bo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { fieldErrors, nz, PersonSelect, Avatar, PRIORITIES, ProjectSelect, TASK_STATUSES, useDuration, usePriorityLabel, useStatusLabel, type Person, type Priority, type TaskRow, type TaskStatus } from './work-common';
import { clock, isDateString, parseDuration } from './work-dates';

export interface TaskDetail extends TaskRow {
  reporter?: Person | null;
  parent?: { id: string; title: string } | null;
  subtasks: { id: string; title: string; status: TaskStatus; assigneeId: string | null; dueDate: string | null; assignee?: Person | null }[];
  comments: { id: string; userId: string; body: string; createdAt: string; user: Person }[];
  loggedMinutes: number;
}

const FORM_ID = 'task-form';

/** Create (taskId = null) or view/edit a task: fields, subtasks, comments and logged time. */
export function TaskSheet({ open, onClose, taskId, defaults }: { open: boolean; onClose: () => void; taskId: string | null; defaults?: { projectId?: string; status?: TaskStatus; assigneeId?: string; parentTaskId?: string } }) {
  const t = useTranslations('bo.work');
  const tc = useTranslations('bo.common');
  const locale = useLocale();
  const errorMessage = useErrorMessage();
  const confirm = useConfirm();
  const { data: me } = useSession();
  const statusLabel = useStatusLabel('task');
  const priorityLabel = usePriorityLabel();
  const duration = useDuration();
  const canUpdate = useCan('task:update');
  const canCreate = useCan('task:create');
  const canDelete = useCan('task:delete');
  const editing = taskId !== null;
  const detail = useResource<TaskDetail>('tasks', editing && open ? `/work/tasks/${taskId}` : null);
  const task = detail.data;
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [newSub, setNewSub] = useState('');
  const [comment, setComment] = useState('');
  const readOnly = editing ? !canUpdate : !canCreate;

  const schema = useMemo(() => {
    const req = tc('errors.required');
    const date = z.string().trim().refine((v) => !v || isDateString(v), tc('errors.invalidDate'));
    return z
      .object({
        title: z.string().trim().min(1, req).max(240),
        description: z.string().trim().max(10000),
        status: z.enum(TASK_STATUSES),
        priority: z.enum(PRIORITIES),
        assigneeId: z.string(),
        projectId: z.string(),
        milestoneId: z.string(),
        startDate: date,
        dueDate: date,
        estimate: z.string().trim().refine((v) => !v || parseDuration(v) !== null, t('tasks.form.errors.estimate')),
        labels: z.string().trim().max(400),
      })
      .refine((v) => !v.startDate || !v.dueDate || v.dueDate >= v.startDate, { message: t('tasks.form.errors.dates'), path: ['dueDate'] });
  }, [t, tc]);
  type Values = z.infer<typeof schema>;

  const initial = (x?: TaskDetail | null): Values => ({
    title: x?.title ?? '',
    description: x?.description ?? '',
    status: x?.status ?? defaults?.status ?? 'TODO',
    priority: x?.priority ?? 'MEDIUM',
    assigneeId: x ? (x.assigneeId ?? '') : (defaults?.assigneeId ?? ''),
    projectId: x ? (x.projectId ?? '') : (defaults?.projectId ?? ''),
    milestoneId: x?.milestoneId ?? '',
    startDate: x?.startDate ?? '',
    dueDate: x?.dueDate ?? '',
    estimate: x?.estimateMinutes ? clock(x.estimateMinutes) : '',
    labels: (x?.labels ?? []).join(', '),
  });

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial(null), mode: 'onBlur' });
  const { register, handleSubmit, reset, watch, setValue, formState } = form;
  const projectId = watch('projectId');
  const isSub = !!(task?.parentTaskId ?? defaults?.parentTaskId);

  useEffect(() => {
    if (!open) return;
    setServerErrors({});
    setServerError(null);
    if (!editing) reset(initial(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);
  useEffect(() => {
    if (task && open) reset(initial(task));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, task && (task as { updatedAt?: string }).updatedAt, open]);

  const milestones = useQuery({
    queryKey: boKey('projects', 'milestones', projectId),
    queryFn: () => api<{ items: { id: string; name: string }[] }>(`/work/projects/${projectId}/milestones`),
    enabled: open && !!projectId,
  });

  // The milestone <option>s arrive after the form was reset with the task's milestone: re-apply it so the select shows it
  // (the browser would otherwise display "None" while the form still holds the id). A choice the user already made wins.
  useEffect(() => {
    if (open && task && milestones.data && projectId === (task.projectId ?? '') && !form.getFieldState('milestoneId', formState).isDirty) setValue('milestoneId', task.milestoneId ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [milestones.data, task?.id, open]);

  const save = useApiMutation<Record<string, unknown>, TaskRow>({
    resource: ['tasks', 'projects', 'calendar'],
    silentError: true,
    mutationFn: (body) => (editing ? api<TaskRow>(`/work/tasks/${taskId}`, { method: 'PATCH', body }) : api<TaskRow>('/work/tasks', { method: 'POST', body })),
    successMessage: editing ? tc('toast.updated') : tc('toast.created'),
    onSuccess: () => onClose(),
  });
  const sub = useApiMutation<{ method: 'POST' | 'PATCH' | 'DELETE'; id?: string; body?: unknown }>({
    resource: ['tasks', 'projects'],
    mutationFn: ({ method, id, body }) => api(id ? `/work/tasks/${id}` : '/work/tasks', { method, body }),
  });
  const remark = useApiMutation<{ id?: string; body?: string }>({
    resource: 'tasks',
    mutationFn: ({ id, body }) => (id ? api(`/work/tasks/${taskId}/comments/${id}`, { method: 'DELETE' }) : api(`/work/tasks/${taskId}/comments`, { method: 'POST', body: { body } })),
    onSuccess: () => setComment(''),
  });
  const remove = useApiMutation<void>({ resource: ['tasks', 'projects', 'calendar'], mutationFn: () => api(`/work/tasks/${taskId}`, { method: 'DELETE' }), successMessage: tc('toast.deleted'), onSuccess: () => onClose() });

  const submit = handleSubmit((v) => {
    setServerErrors({});
    setServerError(null);
    const body: Record<string, unknown> = {
      title: v.title,
      description: nz(v.description),
      status: v.status,
      priority: v.priority,
      assigneeId: nz(v.assigneeId),
      startDate: nz(v.startDate),
      dueDate: nz(v.dueDate),
      estimateMinutes: v.estimate ? parseDuration(v.estimate) : null,
      labels: [...new Set(v.labels.split(/[,;]/).map((s) => s.trim()).filter(Boolean))],
    };
    if (defaults?.parentTaskId && !editing) body.parentTaskId = defaults.parentTaskId;
    if (!isSub) {
      body.projectId = nz(v.projectId);
      body.milestoneId = v.projectId ? nz(v.milestoneId) : null;
    }
    save.mutate(body, {
      onError: (e) => {
        const fe = fieldErrors(e);
        setServerErrors(fe);
        if (!Object.keys(fe).length) setServerError(errorMessage(e));
      },
    });
  });

  const err = (k: keyof Values) => formState.errors[k]?.message ?? serverErrors[k === 'estimate' ? 'estimateMinutes' : k];
  const overEstimate = !!task?.estimateMinutes && task.loggedMinutes > task.estimateMinutes;

  return (
    <FormSheet
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={editing ? (task?.title ?? t('tasks.sheet.loading')) : t('tasks.form.createTitle')}
      description={editing && task ? `${statusLabel(task.status)}${task.project ? ` - ${task.project.code}` : ''}` : undefined}
      width="lg"
      footer={
        <>
          {editing && canDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto text-danger"
              onClick={async () => {
                if (await confirm({ danger: true, title: t('tasks.deleteTitle'), body: t('tasks.deleteBody') })) remove.mutate();
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {tc('actions.delete')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {tc('actions.close')}
          </Button>
          {!readOnly ? (
            <Button type="submit" form={FORM_ID} size="sm" disabled={save.isPending}>
              {tc('actions.save')}
            </Button>
          ) : null}
        </>
      }
    >
      {editing && detail.isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-10 w-2/3" />
        </div>
      ) : editing && detail.error ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <div className="space-y-6">
          <form id={FORM_ID} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
            {serverError ? (
              <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger sm:col-span-2">
                {serverError}
              </p>
            ) : null}
            <fieldset disabled={readOnly} className="contents">
              <Field id="tf-title" label={t('tasks.form.title')} required error={err('title')} className="sm:col-span-2">
                {(a) => <Input {...a} {...register('title')} autoComplete="off" />}
              </Field>
              <Field id="tf-desc" label={t('tasks.form.description')} error={err('description')} className="sm:col-span-2">
                {(a) => <Textarea {...a} {...register('description')} />}
              </Field>
              <Field id="tf-status" label={t('tasks.form.status')} error={err('status')}>
                {(a) => (
                  <Select {...a} {...register('status')}>
                    {TASK_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {statusLabel(s)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field id="tf-priority" label={t('tasks.form.priority')} error={err('priority')}>
                {(a) => (
                  <Select {...a} {...register('priority')}>
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {priorityLabel(p)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field id="tf-assignee" label={t('tasks.form.assignee')} error={err('assigneeId')}>
                {(a) => <PersonSelect {...a} value={watch('assigneeId')} onChange={(v) => setValue('assigneeId', v, { shouldDirty: true })} />}
              </Field>
              <Field id="tf-est" label={t('tasks.form.estimate')} hint={t('tasks.form.estimateHint')} error={err('estimate')}>
                {(a) => <Input {...a} {...register('estimate')} placeholder="1:30" inputMode="text" />}
              </Field>
              {!isSub ? (
                <>
                  <Field id="tf-project" label={t('tasks.form.project')} error={err('projectId')}>
                    {(a) => (
                      <ProjectSelect
                        {...a}
                        value={projectId}
                        onChange={(v) => {
                          setValue('projectId', v, { shouldDirty: true });
                          setValue('milestoneId', '');
                        }}
                      />
                    )}
                  </Field>
                  <Field id="tf-milestone" label={t('tasks.form.milestone')} error={err('milestoneId')}>
                    {(a) => (
                      <Select {...a} {...register('milestoneId')} disabled={!projectId}>
                        <option value="">{t('common.none')}</option>
                        {(milestones.data?.items ?? []).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </>
              ) : null}
              <Field id="tf-start" label={t('tasks.form.startDate')} error={err('startDate')}>
                {(a) => <Input {...a} {...register('startDate')} type="date" />}
              </Field>
              <Field id="tf-due" label={t('tasks.form.dueDate')} error={err('dueDate')}>
                {(a) => <Input {...a} {...register('dueDate')} type="date" />}
              </Field>
              <Field id="tf-labels" label={t('tasks.form.labels')} hint={t('tasks.form.labelsHint')} error={err('labels')} className="sm:col-span-2">
                {(a) => <Input {...a} {...register('labels')} autoComplete="off" />}
              </Field>
            </fieldset>
          </form>

          {editing && task ? (
            <>
              <section aria-labelledby="ts-time" className="rounded-xl border border-border p-4">
                <h3 id="ts-time" className="text-sm font-bold">
                  {t('tasks.sheet.time')}
                </h3>
                <p className="mt-1 text-sm">
                  <span className={overEstimate ? 'font-semibold text-danger' : 'font-semibold'}>{duration(task.loggedMinutes)}</span>
                  {task.estimateMinutes ? <span className="text-muted-foreground"> / {duration(task.estimateMinutes)}</span> : null}
                  {overEstimate ? <span className="ml-2 text-xs text-danger">{t('tasks.sheet.overEstimate')}</span> : null}
                </p>
              </section>

              {!task.parentTaskId ? (
                <section aria-labelledby="ts-sub">
                  <h3 id="ts-sub" className="mb-2 text-sm font-bold">
                    {t('tasks.sheet.subtasks')}
                    {task.subtasks.length ? <span className="ml-2 font-normal text-muted-foreground">{t('tasks.sheet.subtaskProgress', { done: task.subtasks.filter((s) => s.status === 'DONE').length, total: task.subtasks.length })}</span> : null}
                  </h3>
                  <ul className="space-y-1">
                    {task.subtasks.map((s) => (
                      <li key={s.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[rgb(var(--brand-primary))]"
                          checked={s.status === 'DONE'}
                          disabled={!canUpdate || sub.isPending}
                          aria-label={t('tasks.sheet.toggleSubtask', { title: s.title })}
                          onChange={(e) => sub.mutate({ method: 'PATCH', id: s.id, body: { status: e.target.checked ? 'DONE' : 'TODO' } })}
                        />
                        <span className={s.status === 'DONE' ? 'flex-1 text-muted-foreground line-through' : 'flex-1'}>{s.title}</span>
                        {canDelete ? (
                          <button type="button" className="rounded p-1 text-muted-foreground hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${tc('actions.delete')}: ${s.title}`} onClick={() => sub.mutate({ method: 'DELETE', id: s.id })}>
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {canCreate ? (
                    <form
                      className="mt-2 flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newSub.trim()) return;
                        sub.mutate({ method: 'POST', body: { title: newSub.trim(), parentTaskId: task.id } }, { onSuccess: () => setNewSub('') });
                      }}
                    >
                      <Input value={newSub} onChange={(e) => setNewSub(e.target.value)} placeholder={t('tasks.sheet.addSubtask')} aria-label={t('tasks.sheet.addSubtask')} className="h-9" maxLength={240} />
                      <Button type="submit" size="sm" variant="outline" disabled={sub.isPending || !newSub.trim()}>
                        {tc('actions.add')}
                      </Button>
                    </form>
                  ) : null}
                </section>
              ) : task.parent ? (
                <p className="text-sm text-muted-foreground">{t('tasks.sheet.subtaskOf', { title: task.parent.title })}</p>
              ) : null}

              <section aria-labelledby="ts-comments">
                <h3 id="ts-comments" className="mb-2 text-sm font-bold">
                  {t('tasks.sheet.comments')} <Badge tone="neutral">{task.comments.length}</Badge>
                </h3>
                <ul className="space-y-3">
                  {task.comments.map((c) => (
                    <li key={c.id} className="flex gap-2">
                      <Avatar person={c.user} size="md" />
                      <div className="min-w-0 flex-1 rounded-lg bg-surface-sunken px-3 py-2 text-sm">
                        <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span>
                            <span className="font-semibold text-foreground">{c.user.name}</span> - {formatDateTime(c.createdAt, locale)}
                          </span>
                          {(c.userId === me?.id || canDelete) && canUpdate ? (
                            <button type="button" className="rounded p-0.5 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={tc('actions.delete')} onClick={() => remark.mutate({ id: c.id })}>
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          ) : null}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap break-words">{c.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                {canUpdate ? (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (comment.trim()) remark.mutate({ body: comment.trim() });
                    }}
                  >
                    <Textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t('tasks.sheet.writeComment')} aria-label={t('tasks.sheet.writeComment')} className="min-h-[72px]" maxLength={5000} />
                    <Button type="submit" size="sm" variant="outline" disabled={remark.isPending || !comment.trim()}>
                      {t('tasks.sheet.comment')}
                    </Button>
                  </form>
                ) : null}
              </section>
            </>
          ) : null}
        </div>
      )}
    </FormSheet>
  );
}

export type { Priority };
