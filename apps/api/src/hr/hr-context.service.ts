import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { notFound, unprocessable } from '../common/errors.js';
import { PrismaService, type TenantDb } from '../prisma/prisma.service.js';
import { can, ymd } from './hr-common.js';
import type { AttendanceSettings, PayrollSettings } from './hr.schemas.js';

export const DEFAULT_ATTENDANCE: AttendanceSettings = { workStart: '09:00', workEnd: '17:00', graceMinutes: 10, workDays: [1, 2, 3, 4, 5] };
export const DEFAULT_PAYROLL: PayrollSettings = {
  incomeTax: { enabled: false, label: 'SAMPLE rates only. Not tax advice: confirm current statutory rates before use.', brackets: [], liabilityAccount: null },
};

export interface OrgHrConfig {
  attendance: AttendanceSettings;
  payroll: PayrollSettings;
  timezone: string;
  currencyCode: string;
}

/**
 * Cross-cutting HR helpers: the signed-in user's employee record (self-service ownership checks)
 * and the per-organization HR settings (attendance schedule, payroll tax table) kept in `Organization.settings.hr`.
 */
@Injectable()
export class HrContextService {
  constructor(private readonly prisma: PrismaService) {}

  /** The employee record linked to the signed-in user (null for API keys / unlinked users). */
  async me(ctx: AuthContext, db: TenantDb = this.prisma.tenant(ctx.orgId)) {
    if (!ctx.userId) return null;
    return db.employee.findFirst({ where: { userId: ctx.userId, deletedAt: null } });
  }

  async requireMe(ctx: AuthContext, db?: TenantDb) {
    const e = await this.me(ctx, db);
    if (!e) throw unprocessable('NO_EMPLOYEE_PROFILE', 'Your account is not linked to an employee record. Ask HR to link it.');
    return e;
  }

  canSeeCompensation(ctx: AuthContext) {
    return can(ctx, 'employee:read_compensation');
  }

  async config(orgId: string): Promise<OrgHrConfig> {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true, timezone: true, baseCurrencyCode: true } });
    if (!org) throw notFound('Organization');
    const hr = ((org.settings as { hr?: { attendance?: Partial<AttendanceSettings>; payroll?: Partial<PayrollSettings> } } | null)?.hr) ?? {};
    return {
      attendance: { ...DEFAULT_ATTENDANCE, ...(hr.attendance ?? {}) },
      payroll: { incomeTax: { ...DEFAULT_PAYROLL.incomeTax, ...(hr.payroll?.incomeTax ?? {}) } },
      timezone: org.timezone,
      currencyCode: org.baseCurrencyCode,
    };
  }

  /** Atomic merge of one section of `settings.hr` (no read-modify-write race with other settings writers). */
  async saveSection(orgId: string, section: 'attendance' | 'payroll', value: unknown) {
    await this.prisma.$executeRaw`
      UPDATE "Organization"
      SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{hr}', COALESCE("settings" -> 'hr', '{}'::jsonb) || jsonb_build_object(${section}::text, ${JSON.stringify(value)}::jsonb), true),
          "updatedAt" = now()
      WHERE "id" = ${orgId}`;
  }

  /** Public holidays (as YYYY-MM-DD) in an inclusive range. */
  async holidays(orgId: string, from: string, to: string): Promise<Map<string, string>> {
    const rows = await this.prisma.tenant(orgId).holiday.findMany({ where: { date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } } });
    return new Map(rows.map((h) => [ymd(h.date)!, h.name]));
  }
}
