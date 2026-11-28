import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDaysStr, diffDays, todayIn } from './tz.js';
import { assertContact, assertProject, dateIn, dateOnly, decIn, fmt, orgTimeZone } from './work-common.js';
import type { contractCreate, contractListQuery, contractPatch, contractStatusBody } from './work.schemas.js';

type ContractStatus = z.infer<typeof contractStatusBody>['status'];

/** Allowed status workflow. TERMINATED is final; EXPIRED can be reactivated (renewal). */
export const CONTRACT_TRANSITIONS: Record<ContractStatus, ContractStatus[]> = {
  DRAFT: ['SENT', 'ACTIVE', 'TERMINATED'],
  SENT: ['DRAFT', 'SIGNED', 'ACTIVE', 'TERMINATED'],
  SIGNED: ['ACTIVE', 'TERMINATED'],
  ACTIVE: ['EXPIRED', 'TERMINATED'],
  EXPIRED: ['ACTIVE', 'TERMINATED'],
  TERMINATED: [],
};
const EXPIRING_DEFAULT_DAYS = 30;
const INCLUDE = { contact: { select: { id: true, name: true } }, project: { select: { id: true, code: true, name: true } } } satisfies Prisma.ContractInclude;
type Row = Prisma.ContractGetPayload<{ include: typeof INCLUDE }>;

@Injectable()
export class ContractsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
  ) {}

  private view(c: Row, today: string, days = EXPIRING_DEFAULT_DAYS) {
    const end = dateOnly(c.endDate);
    const left = end ? diffDays(today, end) : null;
    const live = c.status === 'ACTIVE' || c.status === 'SIGNED';
    return {
      ...c,
      value: fmt(c.value),
      startDate: dateOnly(c.startDate),
      endDate: end,
      renewalDate: dateOnly(c.renewalDate),
      daysToExpiry: left,
      expiringSoon: live && left !== null && left >= 0 && left <= days,
      /** Still marked active although its end date has passed: needs to be expired or renewed. */
      pastEnd: live && left !== null && left < 0,
    };
  }

  async list(ctx: AuthContext, q: z.infer<typeof contractListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    const today = todayIn(await orgTimeZone(db, ctx.orgId));
    const days = q.days ?? EXPIRING_DEFAULT_DAYS;
    const and: Prisma.ContractWhereInput[] = [];
    if (q.status) and.push({ status: q.status });
    if (q.contactId) and.push({ contactId: q.contactId });
    if (q.projectId) and.push({ projectId: q.projectId });
    if (q.expiring) and.push({ status: { in: ['ACTIVE', 'SIGNED'] }, endDate: { gte: toDate(today), lte: toDate(addDaysStr(today, days)) } });
    if (q.q) {
      const contains = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ title: contains }, { number: contains }, { contact: { name: contains } }] });
    }
    const where = { AND: and };
    const [rows, total] = await Promise.all([
      db.contract.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], include: INCLUDE, ...skipTake(q) }),
      db.contract.count({ where }),
    ]);
    return paged(rows.map((c) => this.view(c, today, days)), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const c = await db.contract.findUnique({ where: { id }, include: INCLUDE });
    if (!c) throw notFound('Contract');
    return { ...this.view(c, todayIn(await orgTimeZone(db, ctx.orgId))), allowedTransitions: CONTRACT_TRANSITIONS[c.status] };
  }

  private checkDates(start?: string | null, end?: string | null) {
    if (start && end && end < start) throw badRequest('INVALID_DATES', 'The end date cannot be before the start date');
  }

  async create(ctx: AuthContext, b: z.infer<typeof contractCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    await assertContact(db, b.contactId);
    if (b.projectId) await assertProject(db, b.projectId);
    this.checkDates(b.startDate, b.endDate);
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { baseCurrencyCode: true } });
    const id = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'CONTRACT');
      const c = await tx.contract.create({
        data: {
          number, title: b.title, contactId: b.contactId, projectId: b.projectId ?? null, body: b.body ?? null, value: decIn(b.value) ?? null, currencyCode: b.currencyCode ?? org.baseCurrencyCode,
          startDate: dateIn(b.startDate) ?? null, endDate: dateIn(b.endDate) ?? null, renewalDate: dateIn(b.renewalDate) ?? null, autoRenew: b.autoRenew ?? false, createdById: ctx.userId ?? null,
        } as never,
        select: { id: true },
      });
      return c.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof contractPatch>) {
    const db = this.prisma.tenant(ctx.orgId);
    const cur = await db.contract.findUnique({ where: { id } });
    if (!cur) throw notFound('Contract');
    if (cur.status === 'TERMINATED') throw conflict('CONTRACT_CLOSED', 'A terminated contract cannot be edited');
    const locksTerms = cur.status === 'SIGNED' || cur.status === 'ACTIVE' || cur.status === 'EXPIRED';
    if (locksTerms && (b.body !== undefined || b.value !== undefined || (b.contactId !== undefined && b.contactId !== cur.contactId) || b.currencyCode !== undefined)) {
      throw conflict('CONTRACT_TERMS_LOCKED', 'The customer, value and terms of a signed contract cannot be changed. Terminate it and draft a new one.');
    }
    if (b.contactId) await assertContact(db, b.contactId);
    if (b.projectId) await assertProject(db, b.projectId);
    this.checkDates(b.startDate === undefined ? dateOnly(cur.startDate) : b.startDate, b.endDate === undefined ? dateOnly(cur.endDate) : b.endDate);
    await db.contract.update({
      where: { id },
      data: { title: b.title, contactId: b.contactId, projectId: b.projectId, body: b.body, value: decIn(b.value), currencyCode: b.currencyCode, startDate: dateIn(b.startDate), endDate: dateIn(b.endDate), renewalDate: dateIn(b.renewalDate), autoRenew: b.autoRenew },
    });
    return this.get(ctx, id);
  }

  async setStatus(ctx: AuthContext, id: string, b: z.infer<typeof contractStatusBody>) {
    const db = this.prisma.tenant(ctx.orgId);
    await db.$transaction(async (tx) => {
      // Lock the row so two concurrent transitions cannot both pass the workflow check.
      const rows = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ status: ContractStatus }[]>`SELECT "status"::text AS status FROM "Contract" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
      const cur = rows[0];
      if (!cur) throw notFound('Contract');
      if (!CONTRACT_TRANSITIONS[cur.status].includes(b.status)) throw conflict('INVALID_STATUS_TRANSITION', `A ${cur.status.toLowerCase()} contract cannot become ${b.status.toLowerCase()}`, { from: cur.status, to: b.status, allowed: CONTRACT_TRANSITIONS[cur.status] });
      if (b.status === 'SIGNED' && !b.signedByName) throw badRequest('SIGNER_REQUIRED', 'Enter the name of the person who signed');
      await tx.contract.update({ where: { id }, data: { status: b.status, ...(b.status === 'SIGNED' ? { signedAt: new Date(), signedByName: b.signedByName } : {}) } });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const c = await db.contract.findUnique({ where: { id }, select: { status: true } });
    if (!c) throw notFound('Contract');
    if (c.status !== 'DRAFT') throw conflict('CONTRACT_NOT_DRAFT', 'Only draft contracts can be deleted. Terminate the contract instead.');
    await db.contract.deleteMany({ where: { id, status: 'DRAFT' } });
  }
}
