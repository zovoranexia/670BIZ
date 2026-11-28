import { z } from 'zod';
import { dateString, pageQuery } from '../common/pagination.js';

const id = z.string().min(1).max(40);
const optStr = (max: number) => z.string().trim().max(max).nullable().optional();
// 12 integer digits keeps every amount (and the sum of up to 50 claim lines) inside the Decimal(19,4) columns: larger values would be a 500.
const money = z.coerce.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Use a non-negative amount (up to 12 digits) with up to 4 decimals');
const pct = z.coerce.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Use a percentage between 0 and 100').refine((v) => Number(v) <= 100, 'Max 100');
const currency = z.string().trim().length(3).transform((s) => s.toUpperCase());
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export const idParam = z.object({ id });

// ------------------------------------------------------------------ departments
export const departmentCreate = z.object({
  name: z.string().trim().min(1).max(120),
  code: optStr(20),
  parentId: id.nullable().optional(),
  headEmployeeId: id.nullable().optional(),
});
export const departmentPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  code: optStr(20),
  parentId: id.nullable().optional(),
  headEmployeeId: id.nullable().optional(),
});

// ------------------------------------------------------------------ employees
export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const;
export const EMPLOYEE_STATUSES = ['ACTIVE', 'PROBATION', 'ON_LEAVE', 'RESIGNED', 'TERMINATED'] as const;
export const PAY_FREQUENCIES = ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const;
/** Fields only holders of `employee:read_compensation` may read or write. */
export const SENSITIVE_FIELDS = ['baseSalary', 'payFrequency', 'currencyCode', 'bankName', 'bankAccountNumber', 'nationalId', 'taxId', 'socialSecurityNo'] as const;

const emergencyContact = z.object({ name: z.string().trim().min(1).max(120), phone: z.string().trim().min(3).max(40), relationship: optStr(60) }).nullable().optional();

const employeeShape = {
  userId: id.nullable().optional(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: optStr(40),
  dateOfBirth: dateString.nullable().optional(),
  gender: optStr(30),
  addressLine1: optStr(200),
  city: optStr(100),
  country: z.string().trim().length(2).transform((s) => s.toUpperCase()).nullable().optional(),
  departmentId: id.nullable().optional(),
  jobTitle: optStr(120),
  managerId: id.nullable().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  status: z.enum(EMPLOYEE_STATUSES),
  hireDate: dateString,
  probationEndDate: dateString.nullable().optional(),
  terminationDate: dateString.nullable().optional(),
  emergencyContact,
  // sensitive
  baseSalary: money.optional(),
  payFrequency: z.enum(PAY_FREQUENCIES).optional(),
  currencyCode: currency.optional(),
  bankName: optStr(120),
  bankAccountNumber: optStr(60),
  nationalId: optStr(60),
  taxId: optStr(60),
  socialSecurityNo: optStr(60),
};

export const employeeCreate = z.object({
  ...employeeShape,
  employmentType: employeeShape.employmentType.default('FULL_TIME'),
  status: employeeShape.status.default('ACTIVE'),
});
export const employeePatch = z.object({
  ...employeeShape,
  firstName: employeeShape.firstName.optional(),
  lastName: employeeShape.lastName.optional(),
  employmentType: employeeShape.employmentType.optional(),
  status: employeeShape.status.optional(),
  hireDate: dateString.optional(),
});
export const employeeListQuery = pageQuery.extend({
  status: z.enum(EMPLOYEE_STATUSES).optional(),
  departmentId: id.optional(),
  managerId: id.optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
});

// ------------------------------------------------------------------ settings
export const attendanceSettings = z
  .object({
    workStart: hhmm,
    workEnd: hhmm,
    graceMinutes: z.number().int().min(0).max(240),
    workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  })
  .refine((s) => s.workStart < s.workEnd, { message: 'Work end must be after work start', path: ['workEnd'] })
  .refine((s) => new Set(s.workDays).size === s.workDays.length, { message: 'Duplicate working days', path: ['workDays'] });

const bracket = z.object({ upTo: z.coerce.string().regex(/^\d+(\.\d{1,2})?$/, 'Use an amount with up to 2 decimals').nullable(), rate: pct });
export const payrollSettings = z.object({
  incomeTax: z
    .object({
      enabled: z.boolean(),
      label: z.string().trim().min(1).max(200),
      /** Marginal brackets on taxable pay per pay period: tax = sum of (slice x rate). Last bracket has `upTo: null`. */
      brackets: z.array(bracket).max(12),
      /** Chart code or system key of the liability account credited with withheld tax (default PAYROLL_PAYABLE). */
      liabilityAccount: z.string().trim().min(1).max(40).nullable().optional(),
    })
    .superRefine((t, c) => {
      if (!t.enabled) return;
      if (t.brackets.length === 0) c.addIssue({ code: 'custom', message: 'Add at least one bracket', path: ['brackets'] });
      let prev = -1;
      t.brackets.forEach((b, i) => {
        const last = i === t.brackets.length - 1;
        if (last && b.upTo !== null) c.addIssue({ code: 'custom', message: 'The last bracket must have no upper limit', path: ['brackets', i, 'upTo'] });
        if (!last) {
          if (b.upTo === null) c.addIssue({ code: 'custom', message: 'Only the last bracket may be open-ended', path: ['brackets', i, 'upTo'] });
          else if (Number(b.upTo) <= prev) c.addIssue({ code: 'custom', message: 'Upper limits must increase', path: ['brackets', i, 'upTo'] });
          if (b.upTo !== null) prev = Number(b.upTo);
        }
      });
    }),
});
export type AttendanceSettings = z.infer<typeof attendanceSettings>;
export type PayrollSettings = z.infer<typeof payrollSettings>;

// ------------------------------------------------------------------ attendance
export const attendanceListQuery = pageQuery.extend({
  employeeId: id.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'HOLIDAY', 'REMOTE']).optional(),
});
export const attendanceDailyQuery = z.object({ date: dateString.optional() });
export const attendanceMonthlyQuery = z.object({ month, employeeId: id.optional() });
export const attendanceExportQuery = z.object({ from: dateString, to: dateString, employeeId: id.optional() });
const ATT_STATUS = z.enum(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'HOLIDAY', 'REMOTE']);
export const attendanceManualCreate = z.object({
  employeeId: id,
  date: dateString,
  checkInTime: hhmm.nullable().optional(),
  checkOutTime: hhmm.nullable().optional(),
  status: ATT_STATUS.optional(),
  notes: optStr(500),
  reason: z.string().trim().min(3).max(300),
});
export const attendanceCorrection = z.object({
  checkInTime: hhmm.nullable().optional(),
  checkOutTime: hhmm.nullable().optional(),
  status: ATT_STATUS.optional(),
  notes: optStr(500),
  reason: z.string().trim().min(3).max(300),
});
export const clockBody = z.object({ notes: optStr(300) });

// ------------------------------------------------------------------ leave
export const leaveTypeCreate = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/, 'Use letters, digits, - or _'),
  defaultDaysPerYear: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).default('0'),
  isPaid: z.boolean().default(true),
  requiresApproval: z.boolean().default(true),
  carryOverMaxDays: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).default('0'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  isActive: z.boolean().default(true),
});
export const leaveTypePatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/).optional(),
  defaultDaysPerYear: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
  isPaid: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
  carryOverMaxDays: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  isActive: z.boolean().optional(),
});
export const leaveRequestCreate = z.object({
  employeeId: id.optional(),
  leaveTypeId: id,
  startDate: dateString,
  endDate: dateString,
  isHalfDay: z.boolean().default(false),
  reason: optStr(500),
});
export const leaveRequestQuery = pageQuery.extend({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
  employeeId: id.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
});
export const leaveDecision = z.object({ note: optStr(500) });
export const leaveReject = z.object({ note: z.string().trim().min(1).max(500) });
export const leaveBalanceQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), employeeId: id.optional() });
export const leaveAllocate = z.object({ year: z.number().int().min(2000).max(2100), carryOver: z.boolean().default(false) });
export const leaveBalancePatch = z.object({ entitled: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(), carriedOver: z.coerce.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional() });
export const calendarQuery = z.object({ from: dateString, to: dateString });
export const holidayCreate = z.object({ date: dateString, name: z.string().trim().min(1).max(120) });
export const leaveWorkingDaysQuery = z.object({ startDate: dateString, endDate: dateString, isHalfDay: boolQuery.optional() });

// ------------------------------------------------------------------ expense claims
export const claimLine = z.object({
  expenseDate: dateString,
  category: z.string().trim().min(1).max(80),
  description: optStr(300),
  amount: money.refine((v) => Number(v) > 0, 'Amount must be greater than zero'),
  accountId: id.nullable().optional(),
});
export const claimCreate = z.object({
  employeeId: id.optional(),
  title: z.string().trim().min(1).max(200),
  notes: optStr(1000),
  lines: z.array(claimLine).min(1).max(50),
  submit: z.boolean().default(false),
});
export const claimPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  notes: optStr(1000),
  lines: z.array(claimLine).min(1).max(50).optional(),
});
export const claimListQuery = pageQuery.extend({ status: z.enum(['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID']).optional(), employeeId: id.optional() });
export const claimApprove = z.object({ accounts: z.array(z.object({ itemId: id, accountId: id })).max(50).optional() });
export const claimReject = z.object({ reason: z.string().trim().min(1).max(500) });
export const claimPay = z.object({ bankAccountId: id.optional(), date: dateString.optional() });

// ------------------------------------------------------------------ payroll
export const componentCreate = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,30}$/, 'Use letters, digits, - or _'),
    type: z.enum(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']),
    calcMethod: z.enum(['FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS']).default('FIXED'),
    value: money.default('0'),
    isTaxable: z.boolean().default(true),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    accountId: id.nullable().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.type === 'EARNING' && c.calcMethod === 'PERCENT_OF_GROSS') ctx.addIssue({ code: 'custom', message: 'An earning cannot be a percentage of gross pay', path: ['calcMethod'] });
    if (c.calcMethod !== 'FIXED' && Number(c.value) > 100) ctx.addIssue({ code: 'custom', message: 'A percentage cannot exceed 100', path: ['value'] });
  });
export const componentPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,30}$/).optional(),
  type: z.enum(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']).optional(),
  calcMethod: z.enum(['FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS']).optional(),
  value: money.optional(),
  isTaxable: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  accountId: id.nullable().optional(),
});
export const assignmentCreate = z.object({
  employeeId: id,
  componentId: id,
  valueOverride: money.nullable().optional(),
  effectiveFrom: dateString,
  effectiveTo: dateString.nullable().optional(),
});
export const assignmentQuery = z.object({ employeeId: id.optional(), componentId: id.optional() });
export const assignAll = z.object({ effectiveFrom: dateString });
export const runCreate = z.object({
  name: z.string().trim().min(1).max(120),
  periodStart: dateString,
  periodEnd: dateString,
  payDate: dateString,
  bankAccountId: id.nullable().optional(),
  notes: optStr(1000),
});
export const runPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  periodStart: dateString.optional(),
  periodEnd: dateString.optional(),
  payDate: dateString.optional(),
  bankAccountId: id.nullable().optional(),
  notes: optStr(1000),
});
export const runListQuery = pageQuery.extend({ status: z.enum(['DRAFT', 'CALCULATED', 'APPROVED', 'PAID', 'VOID']).optional() });
export const runPay = z.object({ bankAccountId: id.optional(), date: dateString.optional() });
export const payslipListQuery = pageQuery.extend({ runId: id.optional(), employeeId: id.optional() });

// ------------------------------------------------------------------ policies
export const policyCreate = z.object({
  title: z.string().trim().min(1).max(200),
  category: optStr(80),
  body: z.string().trim().min(1).max(50_000),
  effectiveDate: dateString.nullable().optional(),
  requiresAcknowledgement: z.boolean().default(false),
  isPublished: z.boolean().default(false),
});
export const policyPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  category: optStr(80),
  body: z.string().trim().min(1).max(50_000).optional(),
  effectiveDate: dateString.nullable().optional(),
  requiresAcknowledgement: z.boolean().optional(),
  isPublished: z.boolean().optional(),
  /** Publish a new version: employees must acknowledge again. */
  newVersion: z.boolean().optional(),
});
export const policyListQuery = pageQuery.extend({ category: z.string().trim().max(80).optional(), published: boolQuery.optional() });

// ------------------------------------------------------------------ recruitment
const OPENING_STATUS = z.enum(['DRAFT', 'OPEN', 'ON_HOLD', 'CLOSED']);
export const STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
export const openingCreate = z.object({
  title: z.string().trim().min(1).max(200),
  departmentId: id.nullable().optional(),
  description: optStr(10_000),
  location: optStr(120),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('FULL_TIME'),
  status: OPENING_STATUS.default('DRAFT'),
  openings: z.number().int().min(1).max(500).default(1),
  salaryMin: money.nullable().optional(),
  salaryMax: money.nullable().optional(),
  currencyCode: currency.nullable().optional(),
  closesAt: dateString.nullable().optional(),
  hiringManagerId: id.nullable().optional(),
});
export const openingPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  departmentId: id.nullable().optional(),
  description: optStr(10_000),
  location: optStr(120),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  status: OPENING_STATUS.optional(),
  openings: z.number().int().min(1).max(500).optional(),
  salaryMin: money.nullable().optional(),
  salaryMax: money.nullable().optional(),
  currencyCode: currency.nullable().optional(),
  closesAt: dateString.nullable().optional(),
  hiringManagerId: id.nullable().optional(),
});
export const openingListQuery = pageQuery.extend({ status: OPENING_STATUS.optional() });
export const applicationCreate = z.object({
  jobOpeningId: id,
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: optStr(40),
  coverLetter: optStr(10_000),
  source: optStr(80),
  rating: z.number().int().min(1).max(5).nullable().optional(),
});
export const applicationPatch = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().toLowerCase().email().max(200).optional(),
  phone: optStr(40),
  coverLetter: optStr(10_000),
  source: optStr(80),
  rating: z.number().int().min(1).max(5).nullable().optional(),
});
export const applicationListQuery = pageQuery.extend({ jobOpeningId: id.optional(), stage: z.enum(STAGES).optional() });
export const stageBody = z.object({ stage: z.enum(STAGES), rejectionReason: optStr(500) });
export const interviewCreate = z.object({
  interviewerId: id.nullable().optional(),
  scheduledAt: z.iso.datetime({ offset: true }),
  mode: optStr(60),
});
export const interviewPatch = z.object({
  interviewerId: id.nullable().optional(),
  scheduledAt: z.iso.datetime({ offset: true }).optional(),
  mode: optStr(60),
  feedback: optStr(5000),
  score: z.number().int().min(1).max(10).nullable().optional(),
});
export const hireBody = z.object({
  hireDate: dateString,
  departmentId: id.nullable().optional(),
  managerId: id.nullable().optional(),
  jobTitle: optStr(120),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  baseSalary: money.optional(),
  userId: id.nullable().optional(),
});
