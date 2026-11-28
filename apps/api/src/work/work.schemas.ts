import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

/** Non-negative decimal string (up to 4 dp). Numbers are accepted and stringified, never used in arithmetic. */
export const money = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d+(\.\d{1,4})?$/, 'Use a non-negative amount with up to 4 decimals'));

const id = z.string().min(1).max(40);
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).nullish();
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB colour');

export const PROJECT_STATUS = ['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const BILLING_TYPE = ['NON_BILLABLE', 'FIXED_PRICE', 'TIME_AND_MATERIAL'] as const;
export const TASK_STATUS = ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE'] as const;
export const PRIORITY = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export const EVENT_TYPE = ['MEETING', 'REMINDER', 'DEADLINE', 'LEAVE', 'OTHER'] as const;
export const CONTRACT_STATUS = ['DRAFT', 'SENT', 'SIGNED', 'ACTIVE', 'EXPIRED', 'TERMINATED'] as const;
export const TIME_STATUS = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'BILLED'] as const;
export const VAULT_TYPE = ['LOGIN', 'SECURE_NOTE', 'API_KEY', 'SERVER', 'LICENSE'] as const;

const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

// ------------------------------------------------------------------ projects
// NOTE: no .default() in anything that is also .partial()-ed (Zod 4 re-applies defaults); defaults live in the service.
const projectFields = {
  code: z.string().trim().toUpperCase().min(2).max(24).regex(/^[A-Z0-9][A-Z0-9._-]*$/, 'Letters, digits, dot, dash and underscore only'),
  name: text(160).min(1),
  description: optText(5000),
  contactId: id.nullish(),
  status: z.enum(PROJECT_STATUS),
  billingType: z.enum(BILLING_TYPE),
  fixedPrice: money.nullish(),
  hourlyRate: money.nullish(),
  budgetHours: money.nullish(),
  budgetAmount: money.nullish(),
  currencyCode: z.string().trim().toUpperCase().length(3).nullish(),
  startDate: dateString.nullish(),
  endDate: dateString.nullish(),
  managerId: id.nullish(),
  color: hexColor.nullish(),
};
export const projectCreate = z.object({ ...projectFields, code: projectFields.code.optional(), status: projectFields.status.optional(), billingType: projectFields.billingType.optional() });
export const projectPatch = z.object({ ...projectFields, isArchived: z.boolean() }).partial();

export const projectListQuery = pageQuery.extend({
  status: z.enum(PROJECT_STATUS).optional(),
  billingType: z.enum(BILLING_TYPE).optional(),
  contactId: id.optional(),
  managerId: id.optional(),
  archived: z.enum(['true', 'false', 'all']).optional(),
  sort: z.enum(['name:asc', 'name:desc', 'code:asc', 'code:desc', 'status:asc', 'status:desc', 'endDate:asc', 'endDate:desc', 'createdAt:asc', 'createdAt:desc']).optional(),
});

export const memberBody = z.object({ userId: id, role: z.enum(['manager', 'member', 'viewer']).optional(), hourlyRate: money.nullish() });
export const memberPatch = z.object({ role: z.enum(['manager', 'member', 'viewer']).optional(), hourlyRate: money.nullish() });
export const memberParams = z.object({ id, userId: id });

export const milestoneBody = z.object({
  name: text(160).min(1),
  description: optText(2000),
  dueDate: dateString.nullish(),
  billAmount: money.nullish(),
  invoiceId: id.nullish(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});
export const milestonePatch = milestoneBody.partial().extend({ status: z.enum(['PENDING', 'COMPLETED']).optional() });
export const milestoneParams = z.object({ id, milestoneId: id });

export const billTimeBody = z.object({
  from: dateString.optional(),
  to: dateString.optional(),
  entryIds: z.array(id).min(1).max(1000).optional(),
  issueDate: dateString.optional(),
  dueDate: dateString.optional(),
  taxRateId: id.optional(),
  reference: text(120).optional(),
  notes: text(2000).optional(),
});
export const unbilledQuery = z.object({ from: dateString.optional(), to: dateString.optional() });

// ------------------------------------------------------------------ tasks
const labels = z.array(text(30).min(1)).max(12);
const taskFields = {
  title: text(240).min(1),
  description: optText(10000),
  projectId: id.nullish(),
  milestoneId: id.nullish(),
  parentTaskId: id.nullish(),
  status: z.enum(TASK_STATUS),
  priority: z.enum(PRIORITY),
  assigneeId: id.nullish(),
  startDate: dateString.nullish(),
  dueDate: dateString.nullish(),
  estimateMinutes: z.number().int().min(0).max(100_000).nullish(),
  labels,
};
export const taskCreate = z.object({ ...taskFields, status: taskFields.status.optional(), priority: taskFields.priority.optional(), labels: labels.optional() });
export const taskPatch = z.object(taskFields).partial();

export const taskListQuery = pageQuery.extend({
  projectId: id.optional(),
  milestoneId: id.optional(),
  /** a user id, or `me` */
  assigneeId: z.string().min(1).max(40).optional(),
  unassigned: boolQuery.optional(),
  status: z.string().regex(/^[A-Z_]+(,[A-Z_]+)*$/).optional(),
  priority: z.enum(PRIORITY).optional(),
  due: z.enum(['overdue', 'today', 'week', 'none']).optional(),
  label: text(30).optional(),
  parentTaskId: id.optional(),
  includeSubtasks: boolQuery.optional(),
  sort: z.enum(['dueDate:asc', 'dueDate:desc', 'priority:desc', 'priority:asc', 'title:asc', 'title:desc', 'createdAt:desc', 'createdAt:asc', 'updatedAt:desc']).optional(),
});
export const taskBoardQuery = z.object({
  projectId: id.optional(),
  assigneeId: z.string().min(1).max(40).optional(),
  priority: z.enum(PRIORITY).optional(),
  q: text(120).optional(),
  label: text(30).optional(),
  includeOldDone: boolQuery.optional(),
});
export const taskMoveBody = z
  .object({ status: z.enum(TASK_STATUS), beforeId: id.optional(), afterId: id.optional() })
  .refine((b) => !(b.beforeId && b.afterId && b.beforeId === b.afterId), 'beforeId and afterId must differ');
export const commentBody = z.object({ body: text(5000).min(1) });
export const commentParams = z.object({ id, commentId: id });

// ------------------------------------------------------------------ time
const minutes = z.number().int().min(1).max(24 * 60);
export const timeEntryCreate = z.object({
  workDate: dateString,
  durationMinutes: minutes,
  projectId: id.nullish(),
  taskId: id.nullish(),
  description: optText(1000),
  isBillable: z.boolean().optional(),
});
export const timeEntryPatch = z.object({
  workDate: dateString,
  durationMinutes: minutes,
  projectId: id.nullable(),
  taskId: id.nullable(),
  description: optText(1000),
  isBillable: z.boolean(),
}).partial();
export const timeListQuery = pageQuery.extend({
  userId: z.string().min(1).max(40).optional(),
  projectId: id.optional(),
  taskId: id.optional(),
  status: z.enum(TIME_STATUS).optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  billable: boolQuery.optional(),
});
export const weekQuery = z.object({ weekStart: dateString.optional(), userId: z.string().min(1).max(40).optional() });
export const periodBody = z.object({ from: dateString, to: dateString });
export const idsBody = z.object({ ids: z.array(id).min(1).max(500) });
export const timerStartBody = z.object({ projectId: id.nullish(), taskId: id.nullish(), description: optText(1000), isBillable: z.boolean().optional() });

// ------------------------------------------------------------------ calendar
export const calendarQuery = z.object({
  from: dateString,
  to: dateString,
  layers: z.string().regex(/^(events|tasks|milestones)(,(events|tasks|milestones))*$/).optional(),
  mine: boolQuery.optional(),
});
const isoInstant = z.iso.datetime({ offset: true });
const eventFields = {
  title: text(200).min(1),
  description: optText(5000),
  type: z.enum(EVENT_TYPE),
  allDay: z.boolean(),
  /** Timed events: ISO-8601 instants with offset. */
  startsAt: isoInstant,
  endsAt: isoInstant,
  /** All-day events: org-local dates, end inclusive. */
  startDate: dateString,
  endDate: dateString,
  location: optText(300),
  attendeeUserIds: z.array(id).max(100),
  contactId: id.nullish(),
};
export const eventCreate = z.object({
  title: eventFields.title,
  description: eventFields.description,
  type: eventFields.type.optional(),
  allDay: eventFields.allDay.optional(),
  startsAt: eventFields.startsAt.optional(),
  endsAt: eventFields.endsAt.optional(),
  startDate: eventFields.startDate.optional(),
  endDate: eventFields.endDate.optional(),
  location: eventFields.location,
  attendeeUserIds: eventFields.attendeeUserIds.optional(),
  contactId: eventFields.contactId,
});
export const eventPatch = z.object(eventFields).partial();

// ------------------------------------------------------------------ contracts
const contractFields = {
  title: text(200).min(1),
  contactId: id,
  projectId: id.nullish(),
  body: optText(100_000),
  value: money.nullish(),
  currencyCode: z.string().trim().toUpperCase().length(3).nullish(),
  startDate: dateString.nullish(),
  endDate: dateString.nullish(),
  renewalDate: dateString.nullish(),
  autoRenew: z.boolean(),
};
export const contractCreate = z.object({ ...contractFields, autoRenew: contractFields.autoRenew.optional() });
export const contractPatch = z.object(contractFields).partial();
export const contractListQuery = pageQuery.extend({
  status: z.enum(CONTRACT_STATUS).optional(),
  contactId: id.optional(),
  projectId: id.optional(),
  expiring: boolQuery.optional(),
  days: z.coerce.number().int().min(1).max(365).optional(),
});
export const contractStatusBody = z.object({ status: z.enum(CONTRACT_STATUS), signedByName: text(160).optional() });

// ------------------------------------------------------------------ vault
export const vaultCreate = z.object({
  name: text(160).min(1),
  type: z.enum(VAULT_TYPE).optional(),
  url: optText(500),
  username: optText(200),
  secret: z.string().min(1).max(20_000),
});
export const vaultPatch = z.object({
  name: text(160).min(1),
  type: z.enum(VAULT_TYPE),
  url: optText(500),
  username: optText(200),
  /** Present = rotate the secret. Never returned. */
  secret: z.string().min(1).max(20_000),
}).partial();
export const vaultListQuery = pageQuery.extend({ type: z.enum(VAULT_TYPE).optional() });
export const vaultSharesBody = z.object({ userIds: z.array(id).max(200) });
