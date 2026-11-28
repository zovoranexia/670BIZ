import { Injectable } from '@nestjs/common';
import { Prisma, type ExpenseClaim, type ExpenseClaimItem } from '@prisma/client';
import type { z } from 'zod';
import { asLedgerTx, LedgerService, type PostLine } from '../accounting/ledger.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { r4, sum, ZERO, type Dec } from '../common/money.js';
import { NumberingService } from '../common/numbering.service.js';
import { paged, skipTake, toDate } from '../common/pagination.js';
import { PrismaService, type TenantTx } from '../prisma/prisma.service.js';
import { HrContextService } from './hr-context.service.js';
import { assertCan, can, m4, orgToday, ymdReq } from './hr-common.js';
import type { claimApprove, claimCreate, claimListQuery, claimPatch } from './hr.schemas.js';

type ClaimRow = ExpenseClaim & { items?: ExpenseClaimItem[]; employee?: { id: string; employeeNo: string; firstName: string; lastName: string; userId: string | null } };

function claimDto(c: ClaimRow, extra: Record<string, unknown> = {}) {
  return {
    id: c.id,
    number: c.number,
    employeeId: c.employeeId,
    employee: c.employee ? { id: c.employee.id, employeeNo: c.employee.employeeNo, name: `${c.employee.firstName} ${c.employee.lastName}` } : undefined,
    title: c.title,
    status: c.status,
    currencyCode: c.currencyCode,
    totalAmount: m4(c.totalAmount),
    submittedAt: c.submittedAt,
    approvedById: c.approvedById,
    approvedAt: c.approvedAt,
    rejectionReason: c.rejectionReason,
    paidAt: c.paidAt,
    journalEntryId: c.journalEntryId,
    notes: c.notes,
    createdAt: c.createdAt,
    items: c.items?.map((i) => ({ id: i.id, expenseDate: ymdReq(i.expenseDate), category: i.category, description: i.description, amount: m4(i.amount), accountId: i.accountId })),
    ...extra,
  };
}

@Injectable()
export class ExpenseClaimsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly hr: HrContextService,
  ) {}

  private isApprover(ctx: AuthContext) {
    return can(ctx, 'expense_claim:approve');
  }

  /** Expense accounts approvers can pick when approving (so they need no accounting permission). */
  async expenseAccounts(ctx: AuthContext) {
    return this.prisma.tenant(ctx.orgId).account.findMany({ where: { type: 'EXPENSE', isPostable: true, isActive: true }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' }, take: 300 });
  }

  async list(ctx: AuthContext, q: z.infer<typeof claimListQuery>) {
    const db = this.prisma.tenant(ctx.orgId);
    let employeeId = q.employeeId;
    if (!this.isApprover(ctx)) {
      const me = await this.hr.requireMe(ctx, db);
      if (employeeId && employeeId !== me.id) throw notFound('Employee');
      employeeId = me.id;
    }
    const where: Prisma.ExpenseClaimWhereInput = {
      ...(employeeId ? { employeeId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }, { employee: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }] } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.expenseClaim.findMany({ where, include: { employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, userId: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      db.expenseClaim.count({ where }),
    ]);
    return paged(rows.map((r) => claimDto(r)), total, q);
  }

  async get(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const c = await db.expenseClaim.findFirst({ where: { id }, include: { items: { orderBy: [{ expenseDate: 'asc' }, { id: 'asc' }] }, employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true, userId: true } } } });
    if (!c) throw notFound('Expense claim');
    if (!this.isApprover(ctx) && c.employee.userId !== ctx.userId) throw notFound('Expense claim'); // ownership: others' claims do not exist for you
    const pay = c.status === 'PAID' ? await db.journalEntry.findFirst({ where: { postingKey: `EXPENSE_CLAIM:${id}:PAY` }, select: { id: true, entryNumber: true } }) : null;
    const accrual = c.journalEntryId ? await db.journalEntry.findFirst({ where: { id: c.journalEntryId }, select: { id: true, entryNumber: true } }) : null;
    return claimDto(c, { accrualEntry: accrual, paymentEntry: pay });
  }

  private async validateLines(ctx: AuthContext, lines: z.infer<typeof claimCreate>['lines']) {
    const ids = [...new Set(lines.map((l) => l.accountId).filter((x): x is string => !!x))];
    if (!ids.length) return;
    const found = await this.prisma.tenant(ctx.orgId).account.findMany({ where: { id: { in: ids }, type: 'EXPENSE', isPostable: true, isActive: true }, select: { id: true } });
    if (found.length !== ids.length) throw badRequest('INVALID_ACCOUNT', 'Each line account must be an active expense account');
  }

  private total(lines: { amount: string }[]): Dec {
    return sum(lines.map((l) => r4(l.amount)));
  }

  async create(ctx: AuthContext, b: z.infer<typeof claimCreate>) {
    const db = this.prisma.tenant(ctx.orgId);
    let employeeId: string;
    if (b.employeeId) {
      const me = await this.hr.me(ctx, db);
      if (me?.id !== b.employeeId) assertCan(ctx, 'expense_claim:approve');
      employeeId = b.employeeId;
    } else employeeId = (await this.hr.requireMe(ctx, db)).id;
    if (!(await db.employee.findFirst({ where: { id: employeeId, deletedAt: null }, select: { id: true } }))) throw notFound('Employee');
    await this.validateLines(ctx, b.lines);
    const cfg = await this.hr.config(ctx.orgId);
    const id = await db.$transaction(async (tx) => {
      const number = await this.numbering.next(tx as never, ctx.orgId, 'EXPENSE_CLAIM');
      const c = await tx.expenseClaim.create({
        data: {
          number,
          employeeId,
          title: b.title,
          notes: b.notes ?? null,
          currencyCode: cfg.currencyCode,
          totalAmount: this.total(b.lines),
          status: b.submit ? 'SUBMITTED' : 'DRAFT',
          submittedAt: b.submit ? new Date() : null,
          items: { create: b.lines.map((l) => ({ expenseDate: toDate(l.expenseDate), category: l.category, description: l.description ?? null, amount: l.amount, accountId: l.accountId ?? null })) },
        } as never,
      });
      return c.id;
    });
    return this.get(ctx, id);
  }

  private async ownDraft(ctx: AuthContext, id: string) {
    const db = this.prisma.tenant(ctx.orgId);
    const c = await db.expenseClaim.findFirst({ where: { id }, include: { employee: { select: { userId: true } } } });
    if (!c) throw notFound('Expense claim');
    const mine = !!c.employee.userId && c.employee.userId === ctx.userId;
    if (!mine && !this.isApprover(ctx)) throw notFound('Expense claim');
    return { c, mine };
  }

  async update(ctx: AuthContext, id: string, b: z.infer<typeof claimPatch>) {
    const { c } = await this.ownDraft(ctx, id);
    if (c.status !== 'DRAFT') throw conflict('CLAIM_NOT_DRAFT', 'Only draft claims can be edited');
    if (b.lines) await this.validateLines(ctx, b.lines);
    await this.prisma.tenant(ctx.orgId).$transaction(async (tx) => {
      const flipped = await tx.expenseClaim.updateMany({ where: { id, status: 'DRAFT' }, data: { title: b.title, notes: b.notes, ...(b.lines ? { totalAmount: this.total(b.lines) } : {}) } });
      if (flipped.count !== 1) throw conflict('CLAIM_NOT_DRAFT', 'Only draft claims can be edited');
      if (b.lines) {
        await tx.expenseClaimItem.deleteMany({ where: { claimId: id } });
        await tx.expenseClaimItem.createMany({ data: b.lines.map((l) => ({ claimId: id, expenseDate: toDate(l.expenseDate), category: l.category, description: l.description ?? null, amount: l.amount, accountId: l.accountId ?? null })) });
      }
    });
    return this.get(ctx, id);
  }

  async remove(ctx: AuthContext, id: string) {
    const { c } = await this.ownDraft(ctx, id);
    if (c.status !== 'DRAFT') throw conflict('CLAIM_NOT_DRAFT', 'Only draft claims can be deleted');
    const del = await this.prisma.tenant(ctx.orgId).expenseClaim.deleteMany({ where: { id, status: 'DRAFT' } });
    if (del.count !== 1) throw conflict('CLAIM_NOT_DRAFT', 'Only draft claims can be deleted');
  }

  async submit(ctx: AuthContext, id: string) {
    const { c } = await this.ownDraft(ctx, id);
    const n = await this.prisma.tenant(ctx.orgId).expenseClaimItem.count({ where: { claimId: c.id } });
    if (!n) throw unprocessable('CLAIM_EMPTY', 'Add at least one expense line before submitting');
    const done = await this.prisma.tenant(ctx.orgId).expenseClaim.updateMany({ where: { id, status: { in: ['DRAFT', 'REJECTED'] } }, data: { status: 'SUBMITTED', submittedAt: new Date(), rejectionReason: null } });
    if (done.count !== 1) throw conflict('CLAIM_NOT_SUBMITTABLE', 'This claim cannot be submitted in its current state');
    return this.get(ctx, id);
  }

  private async assertNotOwn(ctx: AuthContext, id: string) {
    const c = await this.prisma.tenant(ctx.orgId).expenseClaim.findFirst({ where: { id }, include: { employee: { select: { userId: true } } } });
    if (!c) throw notFound('Expense claim');
    if (c.employee.userId && c.employee.userId === ctx.userId) throw forbidden('SELF_APPROVAL', 'You cannot approve or pay your own expense claim');
    return c;
  }

  /** SUBMITTED -> APPROVED and posts Dr expense accounts / Cr EXPENSE_CLAIMS_PAYABLE (idempotent on the posting key). */
  async approve(ctx: AuthContext, id: string, b: z.infer<typeof claimApprove>) {
    await this.assertNotOwn(ctx, id);
    const db = this.prisma.tenant(ctx.orgId);
    const tz = (await this.hr.config(ctx.orgId)).timezone;
    await db.$transaction(async (tx) => {
      await this.lockClaim(tx, ctx.orgId, id);
      const c = await tx.expenseClaim.findFirstOrThrow({ where: { id }, include: { items: true } });
      if (c.status === 'APPROVED' || c.status === 'PAID') {
        if (c.journalEntryId) return; // idempotent replay: already approved and posted
      } else if (c.status !== 'SUBMITTED') throw conflict('CLAIM_NOT_SUBMITTED', `A ${c.status.toLowerCase()} claim cannot be approved`);

      if (b.accounts?.length) {
        const ids = b.accounts.map((a) => a.accountId);
        const ok = await tx.account.findMany({ where: { id: { in: ids }, type: 'EXPENSE', isPostable: true, isActive: true }, select: { id: true } });
        if (ok.length !== new Set(ids).size) throw badRequest('INVALID_ACCOUNT', 'Each line account must be an active expense account');
        for (const a of b.accounts) {
          const hit = await tx.expenseClaimItem.updateMany({ where: { id: a.itemId, claimId: id }, data: { accountId: a.accountId } });
          if (hit.count !== 1) throw badRequest('INVALID_ITEM', 'Unknown claim line');
        }
      }
      const items = await tx.expenseClaimItem.findMany({ where: { claimId: id } });
      const total = sum(items.map((i) => i.amount));
      if (total.lessThanOrEqualTo(0)) throw unprocessable('CLAIM_EMPTY', 'A claim must total more than zero');
      const byAccount = new Map<string, Dec>();
      for (const i of items) byAccount.set(i.accountId ?? 'UNCATEGORIZED_EXPENSE', (byAccount.get(i.accountId ?? 'UNCATEGORIZED_EXPENSE') ?? ZERO).plus(i.amount));
      const lines: PostLine[] = [...byAccount].map(([account, debit]) => ({ account, debit, description: `Claim ${c.number}` }));
      lines.push({ account: 'EXPENSE_CLAIMS_PAYABLE', credit: total, description: `Claim ${c.number}: ${c.title}` });
      const entry = await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId,
        date: toDate(orgToday(tz)),
        memo: `Expense claim ${c.number}`,
        sourceType: 'EXPENSE_CLAIM',
        sourceId: id,
        postingKey: `EXPENSE_CLAIM:${id}:APPROVE`,
        createdById: ctx.userId,
        lines,
      });
      await tx.expenseClaim.update({ where: { id }, data: { status: 'APPROVED', totalAmount: total, approvedById: ctx.userId ?? null, approvedAt: new Date(), journalEntryId: entry.id } });
    });
    return this.get(ctx, id);
  }

  async reject(ctx: AuthContext, id: string, reason: string) {
    await this.assertNotOwn(ctx, id);
    const done = await this.prisma.tenant(ctx.orgId).expenseClaim.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'REJECTED', rejectionReason: reason, approvedById: ctx.userId ?? null, approvedAt: new Date() } });
    if (done.count !== 1) throw conflict('CLAIM_NOT_SUBMITTED', 'Only submitted claims can be rejected');
    return this.get(ctx, id);
  }

  /** APPROVED -> PAID: posts Dr EXPENSE_CLAIMS_PAYABLE / Cr bank. A second call replays the same entry. */
  async pay(ctx: AuthContext, id: string, b: { bankAccountId?: string; date?: string }) {
    await this.assertNotOwn(ctx, id);
    const db = this.prisma.tenant(ctx.orgId);
    const tz = (await this.hr.config(ctx.orgId)).timezone;
    await db.$transaction(async (tx) => {
      await this.lockClaim(tx, ctx.orgId, id);
      const c = await tx.expenseClaim.findFirstOrThrow({ where: { id } });
      if (c.status === 'PAID') return; // idempotent
      if (c.status !== 'APPROVED') throw conflict('CLAIM_NOT_APPROVED', 'Only approved claims can be reimbursed');
      const bank = b.bankAccountId ? await tx.bankAccount.findFirst({ where: { id: b.bankAccountId } }) : await tx.bankAccount.findFirst({ where: { isDefault: true, isActive: true } });
      if (!bank || !bank.isActive) throw badRequest('NO_BANK_ACCOUNT', 'Choose an active bank or cash account to pay from');
      if (bank.currencyCode !== c.currencyCode) throw unprocessable('CURRENCY_MISMATCH', `The claim is in ${c.currencyCode} but the bank account is in ${bank.currencyCode}`);
      const date = toDate(b.date ?? orgToday(tz));
      await this.ledger.post(asLedgerTx(tx), {
        organizationId: ctx.orgId,
        date,
        memo: `Reimbursement of claim ${c.number}`,
        sourceType: 'EXPENSE_CLAIM',
        sourceId: id,
        postingKey: `EXPENSE_CLAIM:${id}:PAY`,
        createdById: ctx.userId,
        lines: [
          { account: 'EXPENSE_CLAIMS_PAYABLE', debit: c.totalAmount, description: `Claim ${c.number}` },
          { account: bank.accountId, credit: c.totalAmount, description: `Claim ${c.number}` },
        ],
      });
      await tx.expenseClaim.update({ where: { id }, data: { status: 'PAID', paidAt: new Date() } });
    });
    return this.get(ctx, id);
  }

  private async lockClaim(tx: TenantTx, orgId: string, id: string) {
    const rows = await (tx as unknown as Prisma.TransactionClient).$queryRaw<{ id: string }[]>`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${id} AND "organizationId" = ${orgId} FOR UPDATE`;
    if (!rows[0]) throw notFound('Expense claim');
  }
}
