import { Injectable, Logger } from '@nestjs/common';
import type { Priority, Prisma, SlaPolicy } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, type PageQuery } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { slaBody, slaPatch } from './support.schemas.js';
import {
  ACTIVE_STATUSES,
  businessHoursFromSettings,
  computeDueDates,
  evaluateSla,
  readSlaMeta,
  type BusinessHours,
  type SlaEvaluation,
  type TicketStatusName,
} from './ticket-lifecycle.js';

const SWEEP_EVERY_MS = 60_000;
const SWEEP_LIMIT = 5000;

/** The columns evaluateSla needs. */
export interface SlaTicketRow {
  id: string;
  status: TicketStatusName | string;
  priority: Priority;
  createdAt: Date;
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  firstResponseDueAt: Date | null;
  resolutionDueAt: Date | null;
  slaBreached: boolean;
  slaPolicyId: string | null;
  customFields: unknown;
}

/**
 * SLA policies (one per priority) and the clock rules.
 *
 * Breach detection has two parts: it is always COMPUTED when a ticket is read (`evaluate`), and the
 * persisted `slaBreached` flag is refreshed by `sweep()`. The background workers have no registration
 * hook for new schedules, so `sweep()` runs lazily (at most once a minute per organization) whenever a
 * ticket list or the stats are requested, and on demand through POST /support/sla/sweep.
 */
@Injectable()
export class SlaService {
  private readonly logger = new Logger('Sla');
  private readonly lastSweep = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------ policies CRUD

  async list(ctx: AuthContext, q: PageQuery) {
    const db = this.prisma.tenant(ctx.orgId);
    const where: Prisma.SlaPolicyWhereInput = q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {};
    // At most one policy per priority, so a single page always holds them all.
    const [items, total] = await Promise.all([db.slaPolicy.findMany({ where, include: { _count: { select: { tickets: true } } } }), db.slaPolicy.count({ where })]);
    const bh = await this.businessHours(ctx.orgId);
    const rank: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    items.sort((a, b) => rank[a.priority]! - rank[b.priority]!);
    return { ...paged(items, total, q), businessHours: { days: bh.days, start: minutesToClock(bh.startMinute), end: minutesToClock(bh.endMinute), timezone: bh.timezone } };
  }

  async create(ctx: AuthContext, b: z.infer<typeof slaBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    if (await db.slaPolicy.findFirst({ where: { priority: b.priority }, select: { id: true } })) throw conflict('SLA_PRIORITY_EXISTS', `A policy for ${b.priority} priority already exists`);
    return db.slaPolicy.create({ data: b as never });
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof slaPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.slaPolicy.findUnique({ where: { id } });
    if (!cur) throw notFound('SLA policy');
    const first = b.firstResponseMinutes ?? cur.firstResponseMinutes;
    const resolution = b.resolutionMinutes ?? cur.resolutionMinutes;
    if (resolution < first) throw conflict('SLA_TARGETS_INVALID', 'Resolution target must not be shorter than the first-response target');
    if (b.priority && b.priority !== cur.priority && (await db.slaPolicy.findFirst({ where: { priority: b.priority }, select: { id: true } }))) {
      throw conflict('SLA_PRIORITY_EXISTS', `A policy for ${b.priority} priority already exists`);
    }
    return db.slaPolicy.update({ where: { id }, data: b });
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    if (!(await db.slaPolicy.findUnique({ where: { id }, select: { id: true } }))) throw notFound('SLA policy');
    // Tickets keep their computed due dates; the FK is nulled by the database.
    await db.slaPolicy.delete({ where: { id } });
  }

  // ------------------------------------------------------------------ calculation

  async businessHours(orgId: string): Promise<BusinessHours> {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { timezone: true, settings: true } });
    return businessHoursFromSettings(org?.settings, org?.timezone ?? 'UTC');
  }

  async activePolicy(orgId: string, priority: Priority): Promise<SlaPolicy | null> {
    return this.prisma.tenant(orgId).slaPolicy.findFirst({ where: { priority, isActive: true } });
  }

  /** Policy + due dates for a ticket created at `createdAt` (all null when the org has no active policy for that priority). */
  async targetsFor(orgId: string, priority: Priority, createdAt: Date, pausedMs = 0): Promise<{ slaPolicyId: string | null; firstResponseDueAt: Date | null; resolutionDueAt: Date | null }> {
    const policy = await this.activePolicy(orgId, priority);
    if (!policy) return { slaPolicyId: null, firstResponseDueAt: null, resolutionDueAt: null };
    const due = computeDueDates(createdAt, policy, await this.businessHours(orgId), pausedMs);
    return { slaPolicyId: policy.id, ...due };
  }

  evaluate(t: SlaTicketRow, now = new Date()): SlaEvaluation & { breachedFlag: boolean } {
    const meta = readSlaMeta(t.customFields);
    const ev = evaluateSla({ ...t, pausedAt: meta.pausedAt }, now);
    return { ...ev, breachedFlag: ev.breached || t.slaBreached };
  }

  // ------------------------------------------------------------------ sweep

  /** Runs `sweep` at most once per minute per organization (cheap guard for read paths). */
  async sweepIfStale(orgId: string): Promise<void> {
    const last = this.lastSweep.get(orgId) ?? 0;
    if (Date.now() - last < SWEEP_EVERY_MS) return;
    this.lastSweep.set(orgId, Date.now());
    try {
      await this.sweep(orgId);
    } catch (e) {
      this.logger.warn(`sla sweep failed for ${orgId}: ${(e as Error).message}`);
    }
  }

  /**
   * 1. Gives open tickets that were created without SLA targets (for example from the Client Hub) the active
   *    policy of their priority.
   * 2. Raises `slaBreached` on every ticket whose deadline has passed.
   */
  async sweep(orgId: string, now = new Date()): Promise<{ backfilled: number; flagged: number }> {
    const db = this.prisma.tenant(orgId);
    this.lastSweep.set(orgId, Date.now());

    let backfilled = 0;
    const unset = await db.ticket.findMany({
      where: { status: { in: [...ACTIVE_STATUSES] as never }, slaPolicyId: null, firstResponseDueAt: null, resolutionDueAt: null },
      select: { id: true, priority: true, createdAt: true, customFields: true },
      take: 500,
    });
    for (const t of unset) {
      const targets = await this.targetsFor(orgId, t.priority, t.createdAt, readSlaMeta(t.customFields).pausedMs);
      if (!targets.slaPolicyId) continue;
      await db.ticket.updateMany({ where: { id: t.id, slaPolicyId: null }, data: targets });
      backfilled++;
    }

    const candidates = await db.ticket.findMany({
      where: { slaBreached: false, status: { in: [...ACTIVE_STATUSES] as never }, OR: [{ firstResponseDueAt: { lt: now } }, { resolutionDueAt: { lt: now } }] },
      select: { id: true, status: true, priority: true, createdAt: true, firstRespondedAt: true, resolvedAt: true, firstResponseDueAt: true, resolutionDueAt: true, slaBreached: true, slaPolicyId: true, customFields: true },
      take: SWEEP_LIMIT,
    });
    const breachedIds = candidates.filter((t) => this.evaluate(t, now).breached).map((t) => t.id);
    if (breachedIds.length) await db.ticket.updateMany({ where: { id: { in: breachedIds } }, data: { slaBreached: true } });
    return { backfilled, flagged: breachedIds.length };
  }

  /** Ids of tickets in a given SLA state, evaluated in memory (the rule depends on pause state and creation time). */
  async idsInState(orgId: string, state: 'breached' | 'atRisk', now = new Date()): Promise<string[]> {
    const db = this.prisma.tenant(orgId);
    const rows = await db.ticket.findMany({
      where: state === 'breached' ? { OR: [{ slaBreached: true }, { status: { in: [...ACTIVE_STATUSES] as never }, OR: [{ firstResponseDueAt: { not: null } }, { resolutionDueAt: { not: null } }] }] } : { status: { in: ['OPEN', 'IN_PROGRESS'] }, OR: [{ firstResponseDueAt: { not: null } }, { resolutionDueAt: { not: null } }] },
      select: { id: true, status: true, priority: true, createdAt: true, firstRespondedAt: true, resolvedAt: true, firstResponseDueAt: true, resolutionDueAt: true, slaBreached: true, slaPolicyId: true, customFields: true },
      take: SWEEP_LIMIT,
    });
    return rows
      .filter((t) => {
        const ev = this.evaluate(t, now);
        return state === 'breached' ? ev.breachedFlag : ev.atRisk;
      })
      .map((t) => t.id);
  }
}

const minutesToClock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
