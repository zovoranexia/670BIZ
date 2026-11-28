import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { buildSchedule } from '../src/accounting/depreciation.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

const RUN = `za${uid()}`;
let t: TestApp;
const Dec = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const today = () => new Date().toISOString().slice(0, 10);
const idem = () => `key-${RUN}-${uid()}${uid()}`;

/** `YYYY-MM` of the month `offset` months from now (UTC). */
const ym = (offset: number) => {
  const d = new Date();
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
};

interface Env {
  orgId: string;
  slug: string;
  owner: Session;
  staff: Session;
  /** chart code -> account id */
  acc: Record<string, string>;
  bank: string; // BankAccount id (USD)
  bank2: string; // BankAccount id (USD)
  bankAccountId: string; // ledger account behind `bank`
}

let cachedHash: string | undefined;
async function passwordHash() {
  return (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
}
async function addUser(orgId: string, slug: string, role: string, label: string): Promise<Session> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: await passwordHash() } });
  const roleRow = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: role as never } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: roleRow.id, status: 'ACTIVE' } });
  return login(t, email, PASSWORD, slug);
}

const CHART: { code: string; name: string; type: string; subtype?: string; systemKey?: string; header?: boolean }[] = [
  { code: '1000', name: 'Assets', type: 'ASSET', header: true },
  { code: '1010', name: 'Cash on Hand', type: 'ASSET', subtype: 'CASH' },
  { code: '1350', name: 'Tax Receivable', type: 'ASSET', subtype: 'CURRENT_ASSET', systemKey: 'TAX_RECEIVABLE' },
  { code: '1500', name: 'Equipment', type: 'ASSET', subtype: 'FIXED_ASSET' },
  { code: '1590', name: 'Accumulated Depreciation', type: 'ASSET', subtype: 'ACCUMULATED_DEPRECIATION', systemKey: 'ACCUMULATED_DEPRECIATION' },
  { code: '2100', name: 'Tax Payable', type: 'LIABILITY', subtype: 'TAX_PAYABLE', systemKey: 'TAX_PAYABLE' },
  { code: '3010', name: "Owner's Capital", type: 'EQUITY', subtype: 'OWNER_EQUITY' },
  { code: '3030', name: 'Opening Balance Equity', type: 'EQUITY', subtype: 'OWNER_EQUITY', systemKey: 'OPENING_BALANCE_EQUITY' },
  { code: '4010', name: 'Product Sales', type: 'REVENUE', subtype: 'SALES' },
  { code: '4090', name: 'Other Income', type: 'REVENUE', subtype: 'OTHER_INCOME', systemKey: 'UNCATEGORIZED_INCOME' },
  { code: '6100', name: 'Rent', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE' },
  { code: '6170', name: 'Bank Charges', type: 'EXPENSE', subtype: 'OPERATING_EXPENSE' },
  { code: '6200', name: 'Depreciation Expense', type: 'EXPENSE', subtype: 'DEPRECIATION_EXPENSE', systemKey: 'DEPRECIATION_EXPENSE' },
  { code: '6900', name: 'Uncategorized Expense', type: 'EXPENSE', subtype: 'OTHER_EXPENSE', systemKey: 'UNCATEGORIZED_EXPENSE' },
];

/** A brand-new tenant with its own chart of accounts, two bank accounts and an OWNER + a STAFF user. */
async function makeEnv(label: string): Promise<Env> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug } });
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'CRM', 'SALES'].map((module) => ({ organizationId: org.id, module: module as never })) });
  await t.prisma.account.createMany({
    data: CHART.map((c) => ({ organizationId: org.id, code: c.code, name: c.name, type: c.type as never, subtype: c.subtype as never, systemKey: c.systemKey as never, isSystem: !!c.systemKey, isPostable: !c.header })),
  });
  const accounts = await t.prisma.account.findMany({ where: { organizationId: org.id } });
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const owner = await addUser(org.id, slug, 'OWNER', 'owner');
  const staff = await addUser(org.id, slug, 'STAFF', 'staff');
  // The first transactional request of a fresh process can be slow on a busy shared box; retry a transient 5xx once or twice.
  const mk = async (name: string, openingBalance: string) => {
    for (let attempt = 1; ; attempt++) {
      const r = await t.http.post('/api/accounting/bank-accounts').set(owner.auth).send({ name: `${name}${attempt > 1 ? ` r${attempt}` : ''}`, type: 'BANK', currencyCode: 'USD', openingBalance, openingBalanceDate: today() });
      if (r.status === 201) return r.body;
      if (r.status < 500 || attempt >= 3) assert.equal(r.status, 201, JSON.stringify(r.body));
      await new Promise((res) => setTimeout(res, 500));
    }
  };
  const b1 = await mk(`Main ${RUN}`, '1000');
  const b2 = await mk(`Savings ${RUN}`, '0');
  return { orgId: org.id, slug, owner, staff, acc, bank: b1.id, bank2: b2.id, bankAccountId: b1.accountId };
}

const net = async (orgId: string, accountId: string | undefined) => {
  assert.ok(accountId, 'account id');
  const s = await t.prisma.journalLine.aggregate({ where: { organizationId: orgId, accountId }, _sum: { debit: true, credit: true } });
  return Dec(s._sum.debit ?? 0).minus(s._sum.credit ?? 0);
};
const entriesFor = (orgId: string, sourceType: string, sourceId: string) => t.prisma.journalEntry.findMany({ where: { organizationId: orgId, sourceType: sourceType as never, sourceId }, include: { lines: true } });

async function assertBalanced(e: Env, msg = 'trial balance stays balanced') {
  const tb = (await t.http.get(`/api/accounting/reports/trial-balance?asOf=${today()}`).set(e.owner.auth).expect(200)).body;
  assert.equal(tb.balanced, true, msg);
  assert.equal(Dec(tb.totalDebit).toFixed(4), Dec(tb.totalCredit).toFixed(4), msg);
  // Also straight from the journal: every line of the org nets to zero.
  const s = await t.prisma.journalLine.aggregate({ where: { organizationId: e.orgId }, _sum: { debit: true, credit: true } });
  assert.equal(Dec(s._sum.debit ?? 0).toFixed(4), Dec(s._sum.credit ?? 0).toFixed(4), 'sum(debit) = sum(credit) across the whole org ledger');
}

let A: Env; // the tenant under test
let B: Env; // a second tenant for isolation

before(async () => {
  t = await boot();
  A = await makeEnv('acca');
  B = await makeEnv('accb');
});
after(async () => {
  await t.close();
});

// =============================================================================================================
describe('chart of accounts', () => {
  it('creates an account under a parent and validates the input', async () => {
    const parent = (await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `6${uid().slice(0, 3).replace(/\D/g, '1')}`.slice(0, 4).padEnd(4, '9'), name: `Hdr ${RUN}`, type: 'EXPENSE', isPostable: false }).expect(201)).body;
    const child = (await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `${parent.code}1`, name: `Child ${RUN}`, type: 'EXPENSE', subtype: 'OPERATING_EXPENSE', parentId: parent.id }).expect(201)).body;
    assert.equal(child.parentId, parent.id);
    assert.equal(child.isPostable, true, 'postable by default');

    const dup = await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: child.code, name: 'dup', type: 'EXPENSE' }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE');
    const mismatch = await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `7${uid().slice(0, 3)}`, name: 'wrong type', type: 'REVENUE', parentId: parent.id }).expect(422);
    assert.equal(mismatch.body.code, 'PARENT_TYPE_MISMATCH');
    await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `8${uid().slice(0, 3)}`, name: 'bad subtype', type: 'EXPENSE', subtype: 'NOPE' }).expect(400);
    await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: '', name: 'x', type: 'EXPENSE' }).expect(400);
  });

  it('refuses a parent from another tenant, cycles and self-parenting', async () => {
    const foreign = await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `9${uid().slice(0, 3)}`, name: 'steal', type: 'ASSET', parentId: B.acc['1000'] }).expect(400);
    assert.equal(foreign.body.code, 'PARENT_NOT_FOUND');
    const a = (await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `66${uid().slice(0, 2)}`, name: `cyc a ${RUN}`, type: 'EXPENSE', isPostable: false }).expect(201)).body;
    const b = (await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `67${uid().slice(0, 2)}`, name: `cyc b ${RUN}`, type: 'EXPENSE', parentId: a.id, isPostable: false }).expect(201)).body;
    const cyc = await t.http.patch(`/api/accounting/accounts/${a.id}`).set(A.owner.auth).send({ parentId: b.id }).expect(400);
    assert.equal(cyc.body.code, 'INVALID_PARENT');
    await t.http.patch(`/api/accounting/accounts/${a.id}`).set(A.owner.auth).send({ parentId: a.id }).expect(400);
  });

  it('protects system accounts and accounts with entries; supports delete of unused ones', async () => {
    const sys = await t.http.patch(`/api/accounting/accounts/${A.acc['1590']}`).set(A.owner.auth).send({ isActive: false }).expect(409);
    assert.equal(sys.body.code, 'SYSTEM_ACCOUNT');
    assert.equal((await t.http.delete(`/api/accounting/accounts/${A.acc['1590']}`).set(A.owner.auth).expect(409)).body.code, 'SYSTEM_ACCOUNT');
    assert.equal((await t.http.delete(`/api/accounting/accounts/${A.acc['3030']}`).set(A.owner.auth).expect(409)).body.code, 'SYSTEM_ACCOUNT');
    assert.equal((await t.http.patch(`/api/accounting/accounts/${A.acc['6100']}`).set(A.owner.auth).send({ name: `Rent ${RUN}` }).expect(200)).body.name, `Rent ${RUN}`);

    const bankAcc = A.bankAccountId;
    assert.equal((await t.http.patch(`/api/accounting/accounts/${bankAcc}`).set(A.owner.auth).send({ isActive: false }).expect(409)).body.code, 'ACCOUNT_IN_USE');
    assert.equal((await t.http.patch(`/api/accounting/accounts/${bankAcc}`).set(A.owner.auth).send({ isPostable: false }).expect(409)).body.code, 'ACCOUNT_HAS_ENTRIES');
    assert.equal((await t.http.delete(`/api/accounting/accounts/${bankAcc}`).set(A.owner.auth).expect(409)).body.code, 'ACCOUNT_HAS_ENTRIES');

    const spare = (await t.http.post('/api/accounting/accounts').set(A.owner.auth).send({ code: `68${uid().slice(0, 2)}`, name: `Spare ${RUN}`, type: 'EXPENSE' }).expect(201)).body;
    await t.http.delete(`/api/accounting/accounts/${spare.id}`).set(A.owner.auth).expect(204);
    await t.http.delete(`/api/accounting/accounts/${spare.id}`).set(A.owner.auth).expect(404);
  });

  it('balances endpoint reports natural-side balances per account and is tenant scoped', async () => {
    const res = (await t.http.get('/api/accounting/accounts/balances').set(A.owner.auth).expect(200)).body;
    const bankRow = res.items.find((r: { id: string }) => r.id === A.bankAccountId);
    assert.equal(bankRow.balance, '1000.0000');
    const eq = res.items.find((r: { id: string }) => r.id === A.acc['3030']);
    assert.equal(eq.balance, '1000.0000', 'credit-normal account reports a positive balance');
    assert.ok(!res.items.some((r: { id: string }) => r.id === B.acc['1000']), 'no accounts of another tenant');
    await t.http.get('/api/accounting/accounts/balances?asOf=2020-01-01').set(A.owner.auth).expect(200);
    await t.http.get('/api/accounting/accounts/balances').set(A.staff.auth).expect(403);
  });
});

// =============================================================================================================
describe('bank & cash accounts', () => {
  it('opening balance posts once to the ledger and the live balance matches', async () => {
    const list = (await t.http.get('/api/accounting/bank-accounts').set(A.owner.auth).expect(200)).body as { id: string; balance: string; name: string }[];
    assert.equal(list.find((b) => b.id === A.bank)!.balance, '1000.0000');
    assert.equal(list.find((b) => b.id === A.bank2)!.balance, '0.0000');
    const entries = await entriesFor(A.orgId, 'OPENING_BALANCE', A.bank);
    assert.equal(entries.length, 1);
    await assertBalanced(A, 'balanced after opening balances');

    const detail = (await t.http.get(`/api/accounting/bank-accounts/${A.bank}`).set(A.owner.auth).expect(200)).body;
    assert.equal(detail.balance, '1000.0000');
    assert.equal(detail.recentLines.length, 1);
    assert.equal(detail.recentLines[0].source, 'OPENING_BALANCE');
    assert.equal(detail.recentLines[0].debit, '1000.0000');
  });

  it('validates input, edits metadata and is isolated per tenant and permission', async () => {
    await t.http.post('/api/accounting/bank-accounts').set(A.owner.auth).send({ name: '', currencyCode: 'USD' }).expect(400);
    await t.http.post('/api/accounting/bank-accounts').set(A.owner.auth).send({ name: 'x', currencyCode: 'US' }).expect(400);
    await t.http.post('/api/accounting/bank-accounts').set(A.owner.auth).send({ name: 'x', currencyCode: 'USD', openingBalance: '-5' }).expect(400);
    const upd = (await t.http.patch(`/api/accounting/bank-accounts/${A.bank2}`).set(A.owner.auth).send({ bankName: `BNU ${RUN}`, notes: 'savings' }).expect(200)).body;
    assert.equal(upd.bankName, `BNU ${RUN}`);
    await t.http.get(`/api/accounting/bank-accounts/${A.bank}`).set(B.owner.auth).expect(404);
    await t.http.patch(`/api/accounting/bank-accounts/${A.bank}`).set(B.owner.auth).send({ name: 'hijack' }).expect(404);
    await t.http.get(`/api/accounting/bank-accounts/${A.bank}`).set(A.staff.auth).expect(403);
    await t.http.post('/api/accounting/bank-accounts').set(A.staff.auth).send({ name: 'nope', currencyCode: 'USD' }).expect(403);
    const listB = (await t.http.get('/api/accounting/bank-accounts').set(B.owner.auth).expect(200)).body as { id: string }[];
    assert.ok(!listB.some((b) => b.id === A.bank));
  });
});

// =============================================================================================================
describe('income & expense transactions', () => {
  let taxRateId: string;
  let incomeId: string;
  let incomeKey: string;

  before(async () => {
    const tr = await t.prisma.taxRate.create({ data: { organizationId: A.orgId, name: `VAT ${RUN}`, ratePercent: '10' } });
    taxRateId = tr.id;
  });

  it('income posts Dr bank / Cr revenue, idempotently on a double submit', async () => {
    const before = await net(A.orgId, A.bankAccountId);
    incomeKey = idem();
    const body = { type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '250.50', transactionDate: today(), description: `Consulting ${RUN}`, reference: `R-${RUN}`, idempotencyKey: incomeKey };
    const first = await t.http.post('/api/accounting/transactions').set(A.owner.auth).send(body).expect(201);
    assert.equal(first.body.status, 'POSTED');
    assert.equal(first.body.replayed, false);
    assert.match(first.body.number, /^TXN-/);
    assert.equal(first.body.amount, '250.5000');
    incomeId = first.body.id;

    const replay = await t.http.post('/api/accounting/transactions').set(A.owner.auth).send(body).expect(201);
    assert.equal(replay.body.id, incomeId, 'same transaction returned');
    assert.equal(replay.body.replayed, true);
    assert.equal(await t.prisma.transaction.count({ where: { organizationId: A.orgId, description: `Consulting ${RUN}` } }), 1);

    const entries = await entriesFor(A.orgId, 'TRANSACTION', incomeId);
    assert.equal(entries.length, 1, 'exactly one journal entry');
    const lines = entries[0]!.lines;
    assert.equal(lines.length, 2);
    assert.equal(Dec(lines.find((l) => l.accountId === A.bankAccountId)!.debit).toFixed(4), '250.5000');
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['4010'])!.credit).toFixed(4), '250.5000');
    assert.equal((await net(A.orgId, A.bankAccountId)).minus(before).toFixed(4), '250.5000');
    await assertBalanced(A, 'balanced after income');

    const reused = await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ ...body, amount: '999' }).expect(409);
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('five concurrent submits with the same key create exactly one transaction', async () => {
    const key = idem();
    const body = { type: 'EXPENSE', bankAccountId: A.bank, accountId: A.acc['6100'], amount: '12.34', description: `Concurrent ${RUN}`, idempotencyKey: key };
    const res = await Promise.all(Array.from({ length: 5 }, () => t.http.post('/api/accounting/transactions').set(A.owner.auth).send(body)));
    assert.ok(res.every((r) => r.status === 201), `all 201, got ${res.map((r) => r.status).join(',')}`);
    assert.equal(new Set(res.map((r) => r.body.id)).size, 1, 'one id');
    assert.equal(res.filter((r) => r.body.replayed === false).length, 1, 'only one actually created');
    assert.equal(await t.prisma.transaction.count({ where: { organizationId: A.orgId, description: `Concurrent ${RUN}` } }), 1);
    await assertBalanced(A);
  });

  it('carves the tax out of the gross amount with exact decimals', async () => {
    const inc = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '110.00', taxRateId, idempotencyKey: idem() }).expect(201)).body;
    assert.equal(inc.taxAmount, '10.0000');
    const lines = (await entriesFor(A.orgId, 'TRANSACTION', inc.id))[0]!.lines;
    assert.equal(lines.length, 3);
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['4010'])!.credit).toFixed(4), '100.0000');
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['2100'])!.credit).toFixed(4), '10.0000', 'output tax to Tax Payable');

    const exp = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'EXPENSE', bankAccountId: A.bank, accountId: A.acc['6100'], amount: '33.33', taxRateId, idempotencyKey: idem() }).expect(201)).body;
    assert.equal(exp.taxAmount, '3.0300', '33.33 * 10 / 110 = 3.03');
    const el = (await entriesFor(A.orgId, 'TRANSACTION', exp.id))[0]!.lines;
    assert.equal(Dec(el.find((l) => l.accountId === A.acc['1350'])!.debit).toFixed(4), '3.0300', 'input tax to Tax Receivable');
    assert.equal(Dec(el.find((l) => l.accountId === A.acc['6100'])!.debit).toFixed(4), '30.3000');
    assert.equal(Dec(el.find((l) => l.accountId === A.bankAccountId)!.credit).toFixed(4), '33.3300');
    await assertBalanced(A, 'balanced after taxed transactions');
  });

  it('uncategorised income/expense falls back to the system accounts; categories drive the account', async () => {
    const unc = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'EXPENSE', bankAccountId: A.bank, amount: '5', idempotencyKey: idem() }).expect(201)).body;
    assert.equal(unc.account.code, '6900');
    const cat = (await t.http.post('/api/accounting/transaction-categories').set(A.owner.auth).send({ name: `Rent ${RUN}`, type: 'EXPENSE', accountId: A.acc['6100'] }).expect(201)).body;
    const viaCat = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'EXPENSE', bankAccountId: A.bank, categoryId: cat.id, amount: '7', idempotencyKey: idem() }).expect(201)).body;
    assert.equal(viaCat.account.code, '6100');
    assert.equal(viaCat.category.id, cat.id);
    const wrongType = await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, categoryId: cat.id, amount: '7' }).expect(422);
    assert.equal(wrongType.body.code, 'CATEGORY_TYPE_MISMATCH');
    assert.equal((await t.http.post('/api/accounting/transaction-categories').set(A.owner.auth).send({ name: 'bad', type: 'INCOME', accountId: A.acc['6100'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH');
    const cats = (await t.http.get('/api/accounting/transaction-categories').set(A.owner.auth).expect(200)).body as { id: string }[];
    assert.ok(cats.some((c) => c.id === cat.id));
    assert.equal((await t.http.get('/api/accounting/transaction-categories').set(B.owner.auth).expect(200)).body.length, 0, 'categories are per tenant');
  });

  it('rejects invalid input with clear codes (never a 500)', async () => {
    const post = (b: Record<string, unknown>) => t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '10', ...b });
    assert.equal((await post({ amount: '0' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ amount: '-4' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ amount: '1.23456' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ amount: 'abc' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ transactionDate: '2026-13-40' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ type: 'TRANSFER' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ bankAccountId: 'nope' }).expect(400)).body.code, 'BANK_ACCOUNT_NOT_FOUND');
    assert.equal((await post({ accountId: A.acc['6100'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH', 'income needs a revenue account');
    assert.equal((await post({ accountId: A.acc['1000'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH');
    assert.equal((await post({ contactId: 'ghost' }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
    assert.equal((await post({ taxRateId: 'ghost' }).expect(400)).body.code, 'TAX_RATE_NOT_FOUND');
    assert.equal((await post({ idempotencyKey: 'short' }).expect(400)).body.code, 'VALIDATION_ERROR');
  });

  it('refuses accounts, bank accounts and contacts of another tenant', async () => {
    const foreignAcc = await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: B.acc['4010'], amount: '10' }).expect(400);
    assert.equal(foreignAcc.body.code, 'ACCOUNT_NOT_FOUND');
    const foreignBank = await t.http.post('/api/accounting/transactions').set(B.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: B.acc['4010'], amount: '10' }).expect(400);
    assert.equal(foreignBank.body.code, 'BANK_ACCOUNT_NOT_FOUND');
    const otherContact = await t.prisma.contact.create({ data: { organizationId: B.orgId, name: `Other ${RUN}`, isCustomer: true } });
    assert.equal((await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '10', contactId: otherContact.id }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
  });

  it('list, filters, totals, search, CSV export and tenant isolation', async () => {
    const contact = await t.prisma.contact.create({ data: { organizationId: A.orgId, name: `Client ${RUN}`, isCustomer: true } });
    const tagged = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '40', contactId: contact.id, description: `Tagged ${RUN}`, idempotencyKey: idem() }).expect(201)).body;
    assert.equal(tagged.contact.name, `Client ${RUN}`);

    const byContact = (await t.http.get(`/api/accounting/transactions?contactId=${contact.id}`).set(A.owner.auth).expect(200)).body;
    assert.equal(byContact.meta.total, 1);
    assert.equal(byContact.totals.income, '40.0000');
    assert.equal(byContact.totals.expense, '0.0000');
    const search = (await t.http.get(`/api/accounting/transactions?q=${encodeURIComponent(`Tagged ${RUN}`)}`).set(A.owner.auth).expect(200)).body;
    assert.equal(search.meta.total, 1);
    const searchByContact = (await t.http.get(`/api/accounting/transactions?q=${encodeURIComponent(`Client ${RUN}`)}`).set(A.owner.auth).expect(200)).body;
    assert.equal(searchByContact.meta.total, 1);
    const exp = (await t.http.get('/api/accounting/transactions?type=EXPENSE&status=POSTED&pageSize=100').set(A.owner.auth).expect(200)).body;
    assert.ok(exp.items.length > 0 && exp.items.every((r: { type: string }) => r.type === 'EXPENSE'));
    const range = (await t.http.get('/api/accounting/transactions?from=2001-01-01&to=2001-12-31').set(A.owner.auth).expect(200)).body;
    assert.equal(range.meta.total, 0);

    const csv = await t.http.get(`/api/accounting/transactions/export?q=${encodeURIComponent(RUN)}`).set(A.owner.auth).expect(200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    const lines = csv.text.trim().split(/\r?\n/);
    assert.equal(lines[0], 'Number,Date,Type,Status,Bank account,Account,Category,Contact,Reference,Description,Currency,Tax,Amount');
    assert.ok(lines.length >= 2);
    await t.http.get('/api/accounting/transactions/export').expect(401);

    const bList = (await t.http.get('/api/accounting/transactions').set(B.owner.auth).expect(200)).body;
    assert.equal(bList.meta.total, 0, 'other tenant sees nothing');
    await t.http.get(`/api/accounting/transactions/${tagged.id}`).set(B.owner.auth).expect(404);
    await t.http.patch(`/api/accounting/transactions/${tagged.id}`).set(B.owner.auth).send({ description: 'x' }).expect(404);
    await t.http.post(`/api/accounting/transactions/${tagged.id}/void`).set(B.owner.auth).send({}).expect(404);
  });

  it('PATCH edits only non-financial fields', async () => {
    const upd = (await t.http.patch(`/api/accounting/transactions/${incomeId}`).set(A.owner.auth).send({ description: `Edited ${RUN}`, reference: 'REF-2' }).expect(200)).body;
    assert.equal(upd.description, `Edited ${RUN}`);
    assert.equal(upd.amount, '250.5000');
    await t.http.patch(`/api/accounting/transactions/${incomeId}`).set(A.owner.auth).send({ amount: '1' }).expect(200); // unknown keys are stripped
    assert.equal((await t.http.get(`/api/accounting/transactions/${incomeId}`).set(A.owner.auth).expect(200)).body.amount, '250.5000');
  });

  it('void posts the reversing entry, marks the row VOID and cannot be repeated', async () => {
    const before = await net(A.orgId, A.bankAccountId);
    const v = (await t.http.post(`/api/accounting/transactions/${incomeId}/void`).set(A.owner.auth).send({ reason: `entered twice ${RUN}` }).expect(201)).body;
    assert.equal(v.status, 'VOID');
    assert.ok(v.voidJournalEntry?.entryNumber, 'reversal entry linked');
    assert.equal(before.minus(await net(A.orgId, A.bankAccountId)).toFixed(4), '250.5000', 'bank balance reduced by the voided income');
    const rev = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: A.orgId, id: v.voidJournalEntryId } });
    assert.equal(rev.sourceType, 'REVERSAL');
    const again = await t.http.post(`/api/accounting/transactions/${incomeId}/void`).set(A.owner.auth).send({}).expect(409);
    assert.equal(again.body.code, 'TRANSACTION_VOID');
    assert.equal((await t.http.patch(`/api/accounting/transactions/${incomeId}`).set(A.owner.auth).send({ description: 'x' }).expect(409)).body.code, 'TRANSACTION_VOID');
    // The voided row no longer counts in the list totals.
    const voided = (await t.http.get('/api/accounting/transactions?status=VOID').set(A.owner.auth).expect(200)).body;
    assert.ok(voided.items.some((r: { id: string }) => r.id === incomeId));
    await assertBalanced(A, 'balanced after void');
  });

  it('concurrent voids of the same transaction reverse it exactly once', async () => {
    const tx = (await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'EXPENSE', bankAccountId: A.bank, accountId: A.acc['6100'], amount: '20', idempotencyKey: idem() }).expect(201)).body;
    const res = await Promise.all(Array.from({ length: 4 }, () => t.http.post(`/api/accounting/transactions/${tx.id}/void`).set(A.owner.auth).send({})));
    assert.equal(res.filter((r) => r.status === 201).length, 1);
    assert.ok(res.filter((r) => r.status !== 201).every((r) => r.status === 409));
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, sourceType: 'REVERSAL', reversalOf: { sourceId: tx.id } } }), 1);
    await assertBalanced(A);
  });

  it('a role without the permission gets 403 on every transaction route', async () => {
    const s = A.staff.auth;
    await t.http.get('/api/accounting/transactions').set(s).expect(403);
    await t.http.get('/api/accounting/transactions/export').set(s).expect(403);
    await t.http.get(`/api/accounting/transactions/${incomeId}`).set(s).expect(403);
    await t.http.post('/api/accounting/transactions').set(s).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '5' }).expect(403);
    await t.http.patch(`/api/accounting/transactions/${incomeId}`).set(s).send({ description: 'x' }).expect(403);
    await t.http.post(`/api/accounting/transactions/${incomeId}/void`).set(s).send({}).expect(403);
    await t.http.get('/api/accounting/transaction-categories').set(s).expect(403);
    await t.http.post('/api/accounting/transaction-categories').set(s).send({ name: 'x', type: 'INCOME', accountId: A.acc['4010'] }).expect(403);
    await t.http.get('/api/accounting/transactions').expect(401);
  });
});

// =============================================================================================================
describe('transfers', () => {
  let transferId: string;

  it('posts one balanced entry between two same-currency accounts and is idempotent', async () => {
    const key = idem();
    const body = { fromBankAccountId: A.bank, toBankAccountId: A.bank2, amount: '300', transferDate: today(), description: `Move ${RUN}`, reference: `T-${RUN}`, idempotencyKey: key };
    const b1 = await net(A.orgId, A.bankAccountId);
    const b2 = await net(A.orgId, (await t.prisma.bankAccount.findUniqueOrThrow({ where: { id: A.bank2 } })).accountId);
    const res = await t.http.post('/api/accounting/transfers').set(A.owner.auth).send(body).expect(201);
    transferId = res.body.id;
    assert.equal(res.body.status, 'POSTED');
    assert.match(res.body.number, /^TRF-/);
    assert.equal(res.body.amount, '300.0000');
    const replay = await t.http.post('/api/accounting/transfers').set(A.owner.auth).send(body).expect(201);
    assert.equal(replay.body.id, transferId);
    assert.equal(replay.body.replayed, true);
    assert.equal(await t.prisma.transfer.count({ where: { organizationId: A.orgId, reference: `T-${RUN}` } }), 1);
    const entries = await entriesFor(A.orgId, 'TRANSFER', transferId);
    assert.equal(entries.length, 1, 'one journal entry');
    assert.equal(entries[0]!.lines.length, 2);
    assert.equal(b1.minus(await net(A.orgId, A.bankAccountId)).toFixed(4), '300.0000');
    assert.equal((await net(A.orgId, (await t.prisma.bankAccount.findUniqueOrThrow({ where: { id: A.bank2 } })).accountId)).minus(b2).toFixed(4), '300.0000');
    assert.equal((await t.http.post('/api/accounting/transfers').set(A.owner.auth).send({ ...body, amount: '1' }).expect(409)).body.code, 'IDEMPOTENCY_KEY_REUSED');
    await assertBalanced(A, 'balanced after transfer');
  });

  it('fee is booked to bank charges inside the same entry', async () => {
    const tr = (await t.http.post('/api/accounting/transfers').set(A.owner.auth).send({ fromBankAccountId: A.bank, toBankAccountId: A.bank2, amount: '50', feeAmount: '1.25', idempotencyKey: idem() }).expect(201)).body;
    const lines = (await entriesFor(A.orgId, 'TRANSFER', tr.id))[0]!.lines;
    assert.equal(lines.length, 3);
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['6170'])!.debit).toFixed(4), '1.2500');
    assert.equal(Dec(lines.find((l) => l.accountId === A.bankAccountId)!.credit).toFixed(4), '51.2500');
    await assertBalanced(A);
  });

  it('rejects same account, currency mismatch, unknown accounts and bad amounts with clear codes', async () => {
    const send = (b: Record<string, unknown>) => t.http.post('/api/accounting/transfers').set(A.owner.auth).send({ fromBankAccountId: A.bank, toBankAccountId: A.bank2, amount: '10', ...b });
    assert.equal((await send({ toBankAccountId: A.bank }).expect(400)).body.code, 'TRANSFER_SAME_ACCOUNT');
    assert.equal((await send({ amount: '0' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await send({ amount: '-5' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await send({ toBankAccountId: 'ghost' }).expect(400)).body.code, 'BANK_ACCOUNT_NOT_FOUND');
    assert.equal((await send({ toBankAccountId: B.bank }).expect(400)).body.code, 'BANK_ACCOUNT_NOT_FOUND', 'another tenant\'s bank account is invisible');
    assert.equal((await send({ feeAmount: '1', feeAccountId: A.acc['4010'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH');

    const eur = (await t.http.post('/api/accounting/bank-accounts').set(A.owner.auth).send({ name: `Euro ${RUN}`, type: 'BANK', currencyCode: 'EUR' }).expect(201)).body;
    const mismatch = await send({ toBankAccountId: eur.id }).expect(422);
    assert.equal(mismatch.body.code, 'TRANSFER_CURRENCY_MISMATCH');
    assert.equal(await t.prisma.transfer.count({ where: { organizationId: A.orgId, toBankAccountId: eur.id } }), 0, 'nothing was created');
  });

  it('list/filter, void by reversal, double void and tenant isolation', async () => {
    const list = (await t.http.get(`/api/accounting/transfers?bankAccountId=${A.bank2}`).set(A.owner.auth).expect(200)).body;
    assert.ok(list.items.some((x: { id: string }) => x.id === transferId));
    assert.equal((await t.http.get('/api/accounting/transfers').set(B.owner.auth).expect(200)).body.meta.total, 0);
    await t.http.get(`/api/accounting/transfers/${transferId}`).set(B.owner.auth).expect(404);
    await t.http.post(`/api/accounting/transfers/${transferId}/void`).set(B.owner.auth).send({}).expect(404);

    const before = await net(A.orgId, A.bankAccountId);
    const v = (await t.http.post(`/api/accounting/transfers/${transferId}/void`).set(A.owner.auth).send({ reason: 'wrong account' }).expect(201)).body;
    assert.equal(v.status, 'VOID');
    assert.ok(v.voidJournalEntry);
    assert.equal((await net(A.orgId, A.bankAccountId)).minus(before).toFixed(4), '300.0000', 'money is back in the source account');
    assert.equal((await t.http.post(`/api/accounting/transfers/${transferId}/void`).set(A.owner.auth).send({}).expect(409)).body.code, 'TRANSFER_VOID');
    const voidedList = (await t.http.get('/api/accounting/transfers?status=VOID').set(A.owner.auth).expect(200)).body;
    assert.ok(voidedList.items.some((x: { id: string }) => x.id === transferId));
    const postedList = (await t.http.get('/api/accounting/transfers?status=POSTED&pageSize=100').set(A.owner.auth).expect(200)).body;
    assert.ok(!postedList.items.some((x: { id: string }) => x.id === transferId));
    await assertBalanced(A, 'balanced after transfer void');
  });

  it('permission denial', async () => {
    const s = A.staff.auth;
    await t.http.get('/api/accounting/transfers').set(s).expect(403);
    await t.http.get(`/api/accounting/transfers/${transferId}`).set(s).expect(403);
    await t.http.post('/api/accounting/transfers').set(s).send({ fromBankAccountId: A.bank, toBankAccountId: A.bank2, amount: '1' }).expect(403);
    await t.http.post(`/api/accounting/transfers/${transferId}/void`).set(s).send({}).expect(403);
  });
});

// =============================================================================================================
describe('journal', () => {
  it('manual entry: balanced posts, unbalanced and one-sided are rejected with clear errors', async () => {
    const ok = (await t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: today(), memo: `Manual ${RUN}`, lines: [{ account: A.acc['6100'], debit: '10.5' }, { account: A.acc['3010'], credit: '10.5' }] }).expect(201)).body;
    assert.match(ok.entryNumber, /^JE-/);
    const bad = await t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: today(), lines: [{ account: A.acc['6100'], debit: '10' }, { account: A.acc['3010'], credit: '9.99' }] }).expect(422);
    assert.equal(bad.body.code, 'LEDGER_UNBALANCED');
    await t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: today(), lines: [{ account: A.acc['6100'], debit: '10' }] }).expect(400);
    await t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: today(), lines: [{ account: B.acc['6100'], debit: '10' }, { account: A.acc['3010'], credit: '10' }] }).expect(400); // foreign account id is "not found"
    await t.http.post('/api/accounting/journal').set(A.staff.auth).send({ date: today(), lines: [{ account: A.acc['6100'], debit: '1' }, { account: A.acc['3010'], credit: '1' }] }).expect(403);
    await assertBalanced(A);
  });

  it('reverses manual entries once; entries owned by documents must be corrected through the document', async () => {
    const m = (await t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: today(), memo: `Mistake ${RUN}`, lines: [{ account: A.acc['6100'], debit: '33' }, { account: A.acc['3010'], credit: '33' }] }).expect(201)).body;
    await t.http.post(`/api/accounting/journal/${m.id}/reverse`).set(A.staff.auth).send({ reason: 'x' }).expect(403);
    const rev = (await t.http.post(`/api/accounting/journal/${m.id}/reverse`).set(A.owner.auth).send({ reason: `error ${RUN}` }).expect(201)).body;
    const detail = (await t.http.get(`/api/accounting/journal/${m.id}`).set(A.owner.auth).expect(200)).body;
    assert.equal(detail.reversedBy.id, rev.id);
    const mirror = (await t.http.get(`/api/accounting/journal/${rev.id}`).set(A.owner.auth).expect(200)).body;
    assert.equal(mirror.reversalOf.id, m.id);
    assert.equal((await t.http.post(`/api/accounting/journal/${m.id}/reverse`).set(A.owner.auth).send({}).expect(409)).body.code, 'ALREADY_REVERSED');
    assert.equal((await t.http.post(`/api/accounting/journal/${rev.id}/reverse`).set(A.owner.auth).send({}).expect(409)).body.code, 'ENTRY_IS_REVERSAL');

    const txnEntry = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: A.orgId, sourceType: 'TRANSACTION', reversalOf: null, reversedBy: null } });
    const owned = await t.http.post(`/api/accounting/journal/${txnEntry.id}/reverse`).set(A.owner.auth).send({}).expect(409);
    assert.equal(owned.body.code, 'ENTRY_OWNED_BY_DOCUMENT');
    await t.http.post(`/api/accounting/journal/${m.id}/reverse`).set(B.owner.auth).send({}).expect(404);
    await assertBalanced(A);
  });

  it('lists with date and source filters and validates the filter values', async () => {
    const bySource = (await t.http.get('/api/accounting/journal?source=TRANSFER&pageSize=100').set(A.owner.auth).expect(200)).body;
    assert.ok(bySource.items.length > 0 && bySource.items.every((e: { sourceType: string }) => e.sourceType === 'TRANSFER'));
    const none = (await t.http.get('/api/accounting/journal?from=2001-01-01&to=2001-01-31').set(A.owner.auth).expect(200)).body;
    assert.equal(none.meta.total, 0);
    const search = (await t.http.get(`/api/accounting/journal?q=${encodeURIComponent(`Manual ${RUN}`)}`).set(A.owner.auth).expect(200)).body;
    assert.equal(search.meta.total, 1);
    await t.http.get('/api/accounting/journal?source=BOGUS').set(A.owner.auth).expect(400);
    await t.http.get('/api/accounting/journal?from=yesterday').set(A.owner.auth).expect(400);
    assert.equal((await t.http.get('/api/accounting/journal').set(B.owner.auth).expect(200)).body.meta.total > 0, true, 'B has its own opening entries');
    const bIds = (await t.http.get('/api/accounting/journal?pageSize=100').set(B.owner.auth).expect(200)).body.items.map((e: { id: string }) => e.id);
    assert.ok(!bIds.includes(search.items[0].id), "A's entries never appear in B's journal");
  });
});

// =============================================================================================================
describe('fiscal periods', () => {
  it('a closed period rejects postings from every path with a clean PERIOD_CLOSED error, an open one still works', async () => {
    const invalid = await t.http.post('/api/accounting/fiscal-periods').set(A.owner.auth).send({ name: 'bad', startDate: '2020-02-10', endDate: '2020-02-01' }).expect(400);
    assert.equal(invalid.body.code, 'VALIDATION_ERROR');
    const p = (await t.http.post('/api/accounting/fiscal-periods').set(A.owner.auth).send({ name: `Jan 2020 ${RUN}`, startDate: '2020-01-01', endDate: '2020-01-31' }).expect(201)).body;
    assert.equal((await t.http.post('/api/accounting/fiscal-periods').set(A.owner.auth).send({ name: 'overlap', startDate: '2020-01-15', endDate: '2020-02-15' }).expect(409)).body.code, 'PERIOD_OVERLAP');
    await t.http.post('/api/accounting/fiscal-periods').set(A.staff.auth).send({ name: 'x', startDate: '2019-01-01', endDate: '2019-01-31' }).expect(403);

    // open: postings still fine
    await t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'EXPENSE', bankAccountId: A.bank, accountId: A.acc['6100'], amount: '9', transactionDate: '2020-01-10', idempotencyKey: idem() }).expect(201);

    await t.http.post(`/api/accounting/fiscal-periods/${p.id}/close`).set(A.staff.auth).expect(403);
    await t.http.post(`/api/accounting/fiscal-periods/${p.id}/close`).set(B.owner.auth).expect(404);
    const closed = (await t.http.post(`/api/accounting/fiscal-periods/${p.id}/close`).set(A.owner.auth).expect(201)).body;
    assert.equal(closed.status, 'CLOSED');
    assert.equal((await t.http.post(`/api/accounting/fiscal-periods/${p.id}/close`).set(A.owner.auth).expect(409)).body.code, 'PERIOD_ALREADY_CLOSED');

    const before = await t.prisma.journalEntry.count({ where: { organizationId: A.orgId } });
    const reject = async (res: Promise<{ status: number; body: { code: string } }>, what: string) => {
      const r = await res;
      assert.equal(r.status, 422, `${what}: 422`);
      assert.equal(r.body.code, 'PERIOD_CLOSED', `${what}: PERIOD_CLOSED`);
    };
    await reject(Promise.resolve(t.http.post('/api/accounting/transactions').set(A.owner.auth).send({ type: 'INCOME', bankAccountId: A.bank, accountId: A.acc['4010'], amount: '5', transactionDate: '2020-01-20' })), 'transaction');
    await reject(Promise.resolve(t.http.post('/api/accounting/transfers').set(A.owner.auth).send({ fromBankAccountId: A.bank, toBankAccountId: A.bank2, amount: '5', transferDate: '2020-01-20' })), 'transfer');
    await reject(Promise.resolve(t.http.post('/api/accounting/journal').set(A.owner.auth).send({ date: '2020-01-31', lines: [{ account: A.acc['6100'], debit: '1' }, { account: A.acc['3010'], credit: '1' }] })), 'journal');
    await reject(Promise.resolve(t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send({ name: 'Old', purchaseDate: '2020-01-05', purchaseCost: '100', usefulLifeMonths: 12, assetAccountId: A.acc['1500'], payFromBankAccountId: A.bank })), 'asset purchase');
    await reject(Promise.resolve(t.http.post('/api/accounting/bank-accounts').set(A.owner.auth).send({ name: `Old bank ${RUN}`, currencyCode: 'USD', openingBalance: '10', openingBalanceDate: '2020-01-02' })), 'opening balance');
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId } }), before, 'no journal entry leaked');
    assert.equal(await t.prisma.bankAccount.count({ where: { organizationId: A.orgId, name: `Old bank ${RUN}` } }), 0, 'bank account creation rolled back');

    // voiding a transaction that sits in the closed period must also fail: the reversal is dated today so it works, but a back-dated void is rejected
    const dated = await t.prisma.transaction.findFirstOrThrow({ where: { organizationId: A.orgId, transactionDate: new Date('2020-01-10T00:00:00Z') } });
    await reject(Promise.resolve(t.http.post(`/api/accounting/transactions/${dated.id}/void`).set(A.owner.auth).send({ date: '2020-01-15' })), 'back-dated void');
    // the DB trigger itself still guards the ledger when the application check is bypassed
    await assert.rejects(
      t.prisma.journalEntry.create({ data: { organizationId: A.orgId, entryNumber: `JE-RAW-${RUN}`, entryDate: new Date('2020-01-20T00:00:00Z'), currencyCode: 'USD', sourceType: 'MANUAL' } }),
      /closed fiscal period/,
    );
    const periods = (await t.http.get('/api/accounting/fiscal-periods').set(A.owner.auth).expect(200)).body as { id: string }[];
    assert.ok(periods.some((x) => x.id === p.id));
    assert.equal((await t.http.get('/api/accounting/fiscal-periods').set(B.owner.auth).expect(200)).body.length, 0);
    await assertBalanced(A);
  });
});

// =============================================================================================================
describe('fixed assets and depreciation', () => {
  const sched = (cost: string, salvage: string, life: number, method: 'STRAIGHT_LINE' | 'DECLINING_BALANCE', start = '2026-01-15') =>
    buildSchedule({ purchaseDate: start, cost: Dec(cost), salvage: Dec(salvage), lifeMonths: life, method });

  it('schedule maths is exact to the cent (decimal arithmetic)', () => {
    const sl = sched('1000', '0', 3, 'STRAIGHT_LINE');
    assert.deepEqual(sl.map((r) => r.amount.toFixed(4)), ['333.3333', '333.3333', '333.3334']);
    assert.equal(sl.at(-1)!.accumulated.toFixed(4), '1000.0000');
    assert.equal(sl.at(-1)!.bookValue.toFixed(4), '0.0000');

    const sl2 = sched('2400', '300', 36, 'STRAIGHT_LINE');
    assert.equal(sl2[0]!.amount.toFixed(4), '58.3333');
    assert.equal(sl2.reduce((s, r) => s.plus(r.amount), Dec(0)).toFixed(4), '2100.0000', 'sum of all months is exactly cost - salvage');
    assert.equal(sl2.at(-1)!.bookValue.toFixed(4), '300.0000');

    const odd = sched('0.0003', '0', 7, 'STRAIGHT_LINE');
    assert.equal(odd.reduce((s, r) => s.plus(r.amount), Dec(0)).toFixed(4), '0.0003');
    assert.ok(odd.every((r) => !r.amount.isNegative()));

    const db = sched('1200', '200', 10, 'DECLINING_BALANCE');
    assert.equal(db[0]!.amount.toFixed(4), '240.0000', '1200 * 2/10');
    assert.equal(db[1]!.amount.toFixed(4), '192.0000', '960 * 2/10');
    assert.equal(db.reduce((s, r) => s.plus(r.amount), Dec(0)).toFixed(4), '1000.0000');
    assert.equal(db.at(-1)!.bookValue.toFixed(4), '200.0000', 'never below salvage');
    assert.ok(db.every((r) => !r.amount.isNegative() && r.bookValue.gte(200)));
    // year rollover and month-end dates
    const roll = sched('120', '0', 3, 'STRAIGHT_LINE', '2026-11-30');
    assert.deepEqual(roll.map((r) => r.periodDate), ['2026-11-30', '2026-12-31', '2027-01-31']);
    assert.equal(sched('120', '0', 2, 'STRAIGHT_LINE', '2028-01-31')[1]!.periodDate, '2028-02-29', 'leap year');
  });

  let assetId: string;
  const start = `${ym(-3)}-10`;

  it('registers an asset, posts the purchase from a bank account, and shows the schedule', async () => {
    const before = await net(A.orgId, A.bankAccountId);
    const body = { name: `Laptop ${RUN}`, category: 'Equipment', serialNumber: `SN-${RUN}`, purchaseDate: start, purchaseCost: '2400.00', salvageValue: '300', usefulLifeMonths: 36, assetAccountId: A.acc['1500'], payFromBankAccountId: A.bank, idempotencyKey: idem() };
    const res = await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send(body).expect(201);
    assetId = res.body.id;
    assert.match(res.body.assetNumber, /^FIXED_ASSET-/);
    assert.equal(res.body.status, 'ACTIVE');
    assert.equal(res.body.bookValue, '2400.0000');
    assert.equal(res.body.depreciableBase, '2100.0000');
    assert.equal(res.body.schedule.length, 36);
    assert.equal(res.body.schedule[0].amount, '58.3333');
    assert.equal(res.body.schedule[0].period, ym(-3));
    assert.equal(res.body.accounts.accumulated.code, '1590');
    assert.equal(res.body.accounts.expense.code, '6200');
    assert.equal(before.minus(await net(A.orgId, A.bankAccountId)).toFixed(4), '2400.0000', 'cost left the bank account');
    assert.equal((await net(A.orgId, A.acc['1500'])).toFixed(4), '2400.0000');

    const replay = await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send(body).expect(201);
    assert.equal(replay.body.id, assetId, 'double submit returns the same asset');
    assert.equal(replay.body.replayed, true);
    assert.equal(await t.prisma.fixedAsset.count({ where: { organizationId: A.orgId, name: `Laptop ${RUN}` } }), 1);
    await assertBalanced(A, 'balanced after asset purchase');
  });

  it('double submit without a payment entry is caught by the duplicate guard', async () => {
    const body = { name: `Chair ${RUN}`, purchaseDate: start, purchaseCost: '80', usefulLifeMonths: 12, assetAccountId: A.acc['1500'] };
    const first = await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send(body).expect(201);
    const second = await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send(body).expect(409);
    assert.equal(second.body.code, 'DUPLICATE_ASSET');
    await t.http.delete(`/api/accounting/fixed-assets/${first.body.id}`).set(A.owner.auth).expect(204);
    await t.http.delete(`/api/accounting/fixed-assets/${first.body.id}`).set(A.owner.auth).expect(404);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, sourceId: first.body.id } }), 0, 'an unpaid asset leaves no entry');
  });

  it('validates the registration input', async () => {
    const ok = { name: `Bad ${RUN}`, purchaseDate: start, purchaseCost: '100', usefulLifeMonths: 12, assetAccountId: A.acc['1500'] };
    const post = (b: Record<string, unknown>) => t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send({ ...ok, ...b });
    assert.equal((await post({ purchaseCost: '0' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ usefulLifeMonths: 0 }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ usefulLifeMonths: 2.5 }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ purchaseDate: 'nope' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ depreciationMethod: 'MAGIC' }).expect(400)).body.code, 'VALIDATION_ERROR');
    assert.equal((await post({ salvageValue: '100' }).expect(422)).body.code, 'INVALID_SALVAGE');
    assert.equal((await post({ assetAccountId: A.acc['6100'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH');
    assert.equal((await post({ assetAccountId: B.acc['1500'] }).expect(400)).body.code, 'ACCOUNT_NOT_FOUND');
    assert.equal((await post({ payFromBankAccountId: B.bank }).expect(400)).body.code, 'BANK_ACCOUNT_NOT_FOUND');
    assert.equal((await post({ depreciationExpenseAccountId: A.acc['4010'] }).expect(422)).body.code, 'ACCOUNT_TYPE_MISMATCH');
    assert.equal(await t.prisma.fixedAsset.count({ where: { organizationId: A.orgId, name: `Bad ${RUN}` } }), 0);
  });

  it('preview and monthly run post the exact schedule amount once per asset+period', async () => {
    const period = ym(-3);
    const pv = (await t.http.get(`/api/accounting/fixed-assets/depreciation/preview?period=${period}`).set(A.owner.auth).expect(200)).body;
    const row = pv.items.find((i: { assetId: string }) => i.assetId === assetId);
    assert.equal(row.status, 'DUE');
    assert.equal(row.amount, '58.3333');

    const run = (await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period }).expect(201)).body;
    assert.equal(run.period, period);
    const mine = run.results.find((r: { assetId: string }) => r.assetId === assetId);
    assert.equal(mine.status, 'POSTED');
    assert.equal(mine.amount, '58.3333');
    assert.equal((await net(A.orgId, A.acc['1590'])).toFixed(4), '-58.3333', 'accumulated depreciation credited');
    assert.equal((await net(A.orgId, A.acc['6200'])).toFixed(4), '58.3333', 'expense debited');
    const a1 = await t.prisma.fixedAsset.findUniqueOrThrow({ where: { id: assetId } });
    assert.equal(Dec(a1.accumulatedDepreciation).toFixed(4), '58.3333');
    await assertBalanced(A, 'balanced after depreciation');

    // idempotent re-run: nothing new is posted
    const entriesBefore = await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, sourceType: 'ASSET_DEPRECIATION' } });
    const again = (await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period }).expect(201)).body;
    assert.equal(again.results.find((r: { assetId: string }) => r.assetId === assetId).status, 'SKIPPED');
    assert.equal(again.results.find((r: { assetId: string }) => r.assetId === assetId).reason, 'ALREADY_POSTED');
    assert.equal(again.posted, 0);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, sourceType: 'ASSET_DEPRECIATION' } }), entriesBefore);
    assert.equal((await net(A.orgId, A.acc['1590'])).toFixed(4), '-58.3333');

    // three concurrent runs of the NEXT month still post one entry in total
    const next = ym(-2);
    const par = await Promise.all(Array.from({ length: 3 }, () => t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: next })));
    assert.ok(par.every((r) => r.status === 201));
    assert.equal(par.reduce((s, r) => s + (r.body.results.filter((x: { assetId: string; status: string }) => x.assetId === assetId && x.status === 'POSTED').length as number), 0), 1, 'posted exactly once across concurrent runs');
    assert.equal((await net(A.orgId, A.acc['1590'])).toFixed(4), '-116.6666');
    assert.equal(await t.prisma.fixedAssetDepreciation.count({ where: { assetId } }), 2);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, postingKey: { in: [`ASSET_DEP:${assetId}:${period}`, `ASSET_DEP:${assetId}:${next}`] } } }), 2);

    const detail = (await t.http.get(`/api/accounting/fixed-assets/${assetId}`).set(A.owner.auth).expect(200)).body;
    assert.equal(detail.accumulatedDepreciation, '116.6666');
    assert.equal(detail.bookValue, '2283.3334');
    assert.deepEqual(detail.schedule.slice(0, 3).map((r: { posted: boolean }) => r.posted), [true, true, false]);
    assert.ok(detail.schedule[0].journalEntry.entryNumber);
    await assertBalanced(A);
  });

  it('refuses future months, validates the period and honours the closed-period rule', async () => {
    assert.equal((await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(1) }).expect(422)).body.code, 'PERIOD_IN_FUTURE');
    await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: '2026-13' }).expect(400);
    await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({}).expect(400);
    const before = await t.prisma.journalEntry.count({ where: { organizationId: A.orgId } });
    const p = (await t.http.post('/api/accounting/fiscal-periods').set(A.owner.auth).send({ name: `Dep close ${RUN}`, startDate: `${ym(-1)}-01`, endDate: `${ym(-1)}-28` }).expect(201)).body;
    await t.http.post(`/api/accounting/fiscal-periods/${p.id}/close`).set(A.owner.auth).expect(201);
    // the post date for ym(-1) is its last day (29-31) which may fall outside the closed range; use a range ending on the real last day
    const lastDay = new Date(Date.UTC(Number(ym(-1).slice(0, 4)), Number(ym(-1).slice(5)), 0)).getUTCDate();
    if (lastDay > 28) {
      const p2 = (await t.http.post('/api/accounting/fiscal-periods').set(A.owner.auth).send({ name: `Dep close tail ${RUN}`, startDate: `${ym(-1)}-29`, endDate: `${ym(-1)}-${lastDay}` }).expect(201)).body;
      await t.http.post(`/api/accounting/fiscal-periods/${p2.id}/close`).set(A.owner.auth).expect(201);
    }
    const res = await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(-1) }).expect(422);
    assert.equal(res.body.code, 'PERIOD_CLOSED');
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId } }), before, 'nothing posted');
  });

  it('PATCH: descriptive fields always, financial terms only before depreciation', async () => {
    const upd = (await t.http.patch(`/api/accounting/fixed-assets/${assetId}`).set(A.owner.auth).send({ location: 'HQ', notes: 'n' }).expect(200)).body;
    assert.equal(upd.location, 'HQ');
    assert.equal((await t.http.patch(`/api/accounting/fixed-assets/${assetId}`).set(A.owner.auth).send({ usefulLifeMonths: 24 }).expect(409)).body.code, 'ASSET_HAS_DEPRECIATION');
    assert.equal((await t.http.delete(`/api/accounting/fixed-assets/${assetId}`).set(A.owner.auth).expect(409)).body.code, 'ASSET_HAS_DEPRECIATION');

    const fresh = (await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send({ name: `Desk ${RUN}`, purchaseDate: `${ym(0)}-01`, purchaseCost: '600', usefulLifeMonths: 60, assetAccountId: A.acc['1500'] }).expect(201)).body;
    const changed = (await t.http.patch(`/api/accounting/fixed-assets/${fresh.id}`).set(A.owner.auth).send({ usefulLifeMonths: 30, depreciationMethod: 'DECLINING_BALANCE', salvageValue: '60' }).expect(200)).body;
    assert.equal(changed.schedule.length, 30);
    assert.equal(changed.depreciationMethod, 'DECLINING_BALANCE');
    assert.equal((await t.http.patch(`/api/accounting/fixed-assets/${fresh.id}`).set(A.owner.auth).send({ salvageValue: '600' }).expect(422)).body.code, 'INVALID_SALVAGE');
  });

  it('dispose with proceeds posts gain/loss, clears the books for the asset and cannot repeat', async () => {
    // asset: cost 2400, accumulated 116.6666 -> book value 2283.3334. Sell for 2000 => loss 283.3334.
    const bankBefore = await net(A.orgId, A.bankAccountId);
    assert.equal((await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(A.owner.auth).send({ date: today(), proceeds: '2000' }).expect(400)).body.code, 'BANK_ACCOUNT_REQUIRED');
    assert.equal((await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(A.owner.auth).send({ date: '2001-01-01' }).expect(400)).body.code, 'INVALID_DATE');
    const d = (await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(A.owner.auth).send({ date: today(), proceeds: '2000', bankAccountId: A.bank, reason: 'sold' }).expect(201)).body;
    assert.equal(d.status, 'DISPOSED');
    assert.equal(d.disposalAmount, '2000.0000');
    const lines = (await entriesFor(A.orgId, 'ASSET_DISPOSAL', assetId))[0]!.lines;
    assert.equal(lines.length, 4);
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['1500'])!.credit).toFixed(4), '2400.0000');
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['1590'])!.debit).toFixed(4), '116.6666');
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['6900'])!.debit).toFixed(4), '283.3334', 'loss on disposal');
    assert.equal((await net(A.orgId, A.bankAccountId)).minus(bankBefore).toFixed(4), '2000.0000');
    assert.equal((await net(A.orgId, A.acc['1500'])).toFixed(4), '0.0000', 'asset account cleared (the only asset on it was this laptop + desk is unpaid)');
    assert.equal((await net(A.orgId, A.acc['1590'])).toFixed(4), '0.0000');
    await assertBalanced(A, 'balanced after disposal');
    assert.equal((await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(A.owner.auth).send({ date: today() }).expect(409)).body.code, 'ASSET_DISPOSED');
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: A.orgId, sourceType: 'ASSET_DISPOSAL', sourceId: assetId } }), 1);
    // disposed assets are skipped by later runs
    const run = (await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(0) }).expect(201)).body;
    assert.ok(!run.results.some((r: { assetId: string; status: string }) => r.assetId === assetId && r.status === 'POSTED'));
  });

  it('a gain on disposal goes to income; full depreciation flips the status', async () => {
    const a = (await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send({ name: `Printer ${RUN}`, purchaseDate: `${ym(-2)}-01`, purchaseCost: '90', usefulLifeMonths: 2, assetAccountId: A.acc['1500'], payFromBankAccountId: A.bank, idempotencyKey: idem() }).expect(201)).body;
    await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(-2) }).expect(201);
    await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(-1) }).expect(422); // closed in the previous test
    // the closed range makes ym(-1) unavailable; the 2-month asset therefore still has one month left
    const mid = (await t.http.get(`/api/accounting/fixed-assets/${a.id}`).set(A.owner.auth).expect(200)).body;
    assert.equal(mid.accumulatedDepreciation, '45.0000');
    // sell for more than the book value (45): gain 25 -> other income
    const d = (await t.http.post(`/api/accounting/fixed-assets/${a.id}/dispose`).set(A.owner.auth).send({ date: today(), proceeds: '70', bankAccountId: A.bank }).expect(201)).body;
    assert.equal(d.status, 'DISPOSED');
    const lines = (await entriesFor(A.orgId, 'ASSET_DISPOSAL', a.id))[0]!.lines;
    assert.equal(Dec(lines.find((l) => l.accountId === A.acc['4090'])!.credit).toFixed(4), '25.0000', 'gain credited to Other Income');
    await assertBalanced(A);
  });

  it('full depreciation over the life flips the status to FULLY_DEPRECIATED (backfilled periods)', async () => {
    const a = (await t.http.post('/api/accounting/fixed-assets').set(A.owner.auth).send({ name: `Phone ${RUN}`, purchaseDate: `${ym(-6)}-05`, purchaseCost: '100', usefulLifeMonths: 2, assetAccountId: A.acc['1500'], idempotencyKey: idem() }).expect(201)).body;
    for (const m of [ym(-6), ym(-5)]) await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: m }).expect(201);
    const done = (await t.http.get(`/api/accounting/fixed-assets/${a.id}`).set(A.owner.auth).expect(200)).body;
    assert.equal(done.status, 'FULLY_DEPRECIATED');
    assert.equal(done.accumulatedDepreciation, '100.0000');
    assert.equal(done.bookValue, '0.0000');
    const after = (await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(A.owner.auth).send({ period: ym(-4) }).expect(201)).body;
    assert.ok(!after.results.some((r: { assetId: string }) => r.assetId === a.id), 'fully depreciated assets are no longer part of a run');
    await assertBalanced(A);
  });

  it('list, filters, totals, tenant isolation and permission denial', async () => {
    const list = (await t.http.get(`/api/accounting/fixed-assets?q=${encodeURIComponent(RUN)}&pageSize=100`).set(A.owner.auth).expect(200)).body;
    assert.ok(list.items.length >= 3);
    assert.ok(list.items.every((i: { bookValue: string }) => /^\d+\.\d{4}$/.test(i.bookValue) || /^-/.test(i.bookValue)));
    const disposed = (await t.http.get('/api/accounting/fixed-assets?status=DISPOSED').set(A.owner.auth).expect(200)).body;
    assert.ok(disposed.items.every((i: { status: string }) => i.status === 'DISPOSED'));
    assert.equal((await t.http.get('/api/accounting/fixed-assets').set(B.owner.auth).expect(200)).body.meta.total, 0);
    await t.http.get(`/api/accounting/fixed-assets/${assetId}`).set(B.owner.auth).expect(404);
    await t.http.patch(`/api/accounting/fixed-assets/${assetId}`).set(B.owner.auth).send({ name: 'x' }).expect(404);
    await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(B.owner.auth).send({ date: today() }).expect(404);
    await t.http.delete(`/api/accounting/fixed-assets/${assetId}`).set(B.owner.auth).expect(404);
    const bRun = (await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(B.owner.auth).send({ period: ym(-3) }).expect(201)).body;
    assert.equal(bRun.results.length, 0, "B's run never touches A's assets");

    const s = A.staff.auth;
    await t.http.get('/api/accounting/fixed-assets').set(s).expect(403);
    await t.http.get(`/api/accounting/fixed-assets/${assetId}`).set(s).expect(403);
    await t.http.get(`/api/accounting/fixed-assets/depreciation/preview?period=${ym(-1)}`).set(s).expect(403);
    await t.http.post('/api/accounting/fixed-assets').set(s).send({ name: 'x', purchaseDate: today(), purchaseCost: '1', usefulLifeMonths: 1, assetAccountId: A.acc['1500'] }).expect(403);
    await t.http.post('/api/accounting/fixed-assets/depreciation/run').set(s).send({ period: ym(-3) }).expect(403);
    await t.http.post(`/api/accounting/fixed-assets/${assetId}/dispose`).set(s).send({ date: today() }).expect(403);
    await t.http.delete(`/api/accounting/fixed-assets/${assetId}`).set(s).expect(403);
  });
});

// =============================================================================================================
describe('reports reflect the operations and export CSV', () => {
  it('trial balance, P&L and balance sheet are consistent after all operations', async () => {
    await assertBalanced(A);
    const from = `${ym(-12)}-01`;
    const pnl = (await t.http.get(`/api/accounting/reports/profit-and-loss?from=${from}&to=${today()}`).set(A.owner.auth).expect(200)).body;
    const income = Dec(pnl.revenue.total);
    const expenses = Dec(pnl.expenses.total);
    assert.equal(income.minus(expenses).toFixed(4), Dec(pnl.netIncome).toFixed(4));
    const bs = (await t.http.get(`/api/accounting/reports/balance-sheet?asOf=${today()}`).set(A.owner.auth).expect(200)).body;
    assert.equal(bs.balanced, true, 'assets = liabilities + equity + current earnings');
    const cf = (await t.http.get(`/api/accounting/reports/cash-flow?from=${from}&to=${today()}`).set(A.owner.auth).expect(200)).body;
    assert.equal(Dec(cf.openingBalance).plus(cf.netChange).toFixed(4), Dec(cf.closingBalance).toFixed(4));
    const bankTotal = (await t.http.get('/api/accounting/bank-accounts').set(A.owner.auth).expect(200)).body.reduce((s: Prisma.Decimal, b: { balance: string }) => s.plus(b.balance), Dec(0));
    assert.equal(Dec(cf.closingBalance).toFixed(4), bankTotal.toFixed(4), 'cash flow closing balance equals the sum of live bank balances');
  });

  it('CSV export with the bearer token; denied without permission or token', async () => {
    const csv = await t.http.get(`/api/accounting/reports/trial-balance?asOf=${today()}&format=csv`).set(A.owner.auth).expect(200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.ok(csv.text.startsWith('Code,Account,Type,Debit,Credit'));
    await t.http.get(`/api/accounting/reports/trial-balance?asOf=${today()}&format=csv`).expect(401);
    await t.http.get(`/api/accounting/reports/trial-balance?asOf=${today()}`).set(A.staff.auth).expect(403);
    const gl = await t.http.get(`/api/accounting/reports/general-ledger?accountId=${A.bankAccountId}&from=${ym(-12)}-01&to=${today()}`).set(A.owner.auth).expect(200);
    assert.equal(Dec(gl.body.closingBalance).toFixed(4), (await net(A.orgId, A.bankAccountId)).toFixed(4));
    const foreign = await t.http.get(`/api/accounting/reports/general-ledger?accountId=${A.bankAccountId}&from=${ym(-12)}-01&to=${today()}`).set(B.owner.auth).expect(400);
    assert.equal(foreign.body.code, 'ACCOUNT_NOT_FOUND');
  });
});

// =============================================================================================================
describe('review regressions', () => {
  let C: Env;
  before(async () => {
    C = await makeEnv('accc');
    await t.prisma.account.createMany({
      data: [
        { organizationId: C.orgId, code: '1100', name: 'Accounts Receivable', type: 'ASSET', subtype: 'ACCOUNTS_RECEIVABLE', systemKey: 'ACCOUNTS_RECEIVABLE', isSystem: true },
        { organizationId: C.orgId, code: '2000', name: 'Accounts Payable', type: 'LIABILITY', subtype: 'ACCOUNTS_PAYABLE', systemKey: 'ACCOUNTS_PAYABLE', isSystem: true },
      ],
    });
  });
  const acct = async (code: string) => (await t.prisma.account.findFirstOrThrow({ where: { organizationId: C.orgId, code } })).id;
  const journal = (body: Record<string, unknown>) => t.http.post('/api/accounting/journal').set(C.owner.auth).send(body);

  it('manual journal lines refuse a contact of another organization', async () => {
    const foreignContact = await t.prisma.contact.create({ data: { organizationId: B.orgId, name: `Foreign ${RUN}`, isSupplier: true } });
    const own = await t.prisma.contact.create({ data: { organizationId: C.orgId, name: `Own ${RUN}`, isSupplier: true } });
    const lines = (contactId: string) => [{ account: C.acc['6100'], debit: '5' }, { account: C.acc['3010'], credit: '5', contactId }];
    const res = await journal({ date: today(), lines: lines(foreignContact.id) }).expect(400);
    assert.equal(res.body.code, 'CONTACT_NOT_FOUND');
    assert.equal(await t.prisma.journalLine.count({ where: { contactId: foreignContact.id } }), 0, 'nothing was linked to the foreign contact');
    const ok = (await journal({ date: today(), lines: lines(own.id) }).expect(201)).body;
    assert.equal(await t.prisma.journalLine.count({ where: { entryId: ok.id, contactId: own.id } }), 1);
  });

  it('a supplier statement keeps its sign when the range has no movements', async () => {
    const supplier = await t.prisma.contact.create({ data: { organizationId: C.orgId, name: `Supplier ${RUN}`, isSupplier: true, isCustomer: false } });
    await journal({ date: '2020-02-10', memo: `Bill ${RUN}`, lines: [{ account: C.acc['6100'], debit: '100' }, { account: 'ACCOUNTS_PAYABLE', credit: '100', contactId: supplier.id }] }).expect(201);
    const inRange = (await t.http.get(`/api/accounting/reports/statement?contactId=${supplier.id}&from=2020-02-01&to=2020-02-28`).set(C.owner.auth).expect(200)).body;
    assert.equal(inRange.lines.length, 1);
    assert.equal(inRange.closingBalance, '100.0000', 'we owe the supplier: positive in its own direction');
    const later = (await t.http.get(`/api/accounting/reports/statement?contactId=${supplier.id}&from=2020-03-01&to=2020-03-31`).set(C.owner.auth).expect(200)).body;
    assert.equal(later.lines.length, 0);
    assert.equal(later.openingBalance, '100.0000');
    assert.equal(later.closingBalance, '100.0000');
  });

  it('report ranges reject "from" after "to" (cash flow, general ledger, statement, P&L)', async () => {
    const bad = 'from=2026-02-01&to=2026-01-01';
    for (const path of ['cash-flow', 'profit-and-loss', `general-ledger?accountId=${C.bankAccountId}&`, 'statement?contactId=x&']) {
      const url = `/api/accounting/reports/${path}${path.endsWith('&') ? '' : '?'}${bad}`;
      const r = await t.http.get(url).set(C.owner.auth).expect(400);
      assert.equal(r.body.code, 'VALIDATION_ERROR', path);
    }
  });

  it('gross profit counts accounts by COST_OF_GOODS_SOLD subtype, not by code prefix', async () => {
    const mk = async (code: string, subtype: string) => (await t.http.post('/api/accounting/accounts').set(C.owner.auth).send({ code, name: `${code} ${RUN}`, type: 'EXPENSE', subtype }).expect(201)).body;
    const cogs = await mk('7500', 'COST_OF_GOODS_SOLD');
    const opex = await mk('5500', 'OPERATING_EXPENSE');
    await journal({ date: today(), lines: [{ account: C.bankAccountId, debit: '100' }, { account: C.acc['4010'], credit: '100' }] }).expect(201);
    await journal({ date: today(), lines: [{ account: cogs.id, debit: '30' }, { account: opex.id, debit: '20' }, { account: C.acc['3010'], credit: '50' }] }).expect(201);
    const pnl = (await t.http.get(`/api/accounting/reports/profit-and-loss?from=${today()}&to=${today()}`).set(C.owner.auth).expect(200)).body;
    assert.equal(pnl.revenue.total, '100.0000');
    assert.equal(pnl.grossProfit, '70.0000', 'only the 7500 COGS account is cost of goods sold');
    assert.equal(pnl.netIncome, '45.0000', '100 revenue - 30 COGS - 20 opex - 5 rent from the first test');
  });

  it('a purchase posted with an idempotency key still locks the asset cost and date', async () => {
    const res = (await t.http.post('/api/accounting/fixed-assets').set(C.owner.auth).send({ name: `Press ${RUN}`, purchaseDate: today(), purchaseCost: '500', usefulLifeMonths: 24, assetAccountId: C.acc['1500'], payFromBankAccountId: C.bank, idempotencyKey: idem() }).expect(201)).body;
    const cost = await t.http.patch(`/api/accounting/fixed-assets/${res.id}`).set(C.owner.auth).send({ purchaseCost: '900' }).expect(409);
    assert.equal(cost.body.code, 'ASSET_COST_POSTED');
    await t.http.patch(`/api/accounting/fixed-assets/${res.id}`).set(C.owner.auth).send({ purchaseDate: `${ym(-1)}-02` }).expect(409);
    assert.equal(Dec((await t.prisma.fixedAsset.findUniqueOrThrow({ where: { id: res.id } })).purchaseCost).toFixed(4), '500.0000');
    const ok = (await t.http.patch(`/api/accounting/fixed-assets/${res.id}`).set(C.owner.auth).send({ usefulLifeMonths: 12 }).expect(200)).body;
    assert.equal(ok.schedule.length, 12);
  });

  it('opening balance of a foreign-currency bank account is refused; currency codes are upper-cased', async () => {
    const r = await t.http.post('/api/accounting/bank-accounts').set(C.owner.auth).send({ name: `Euro ob ${RUN}`, currencyCode: 'EUR', openingBalance: '100' }).expect(422);
    assert.equal(r.body.code, 'FX_NOT_ENABLED');
    assert.equal(await t.prisma.bankAccount.count({ where: { organizationId: C.orgId, name: `Euro ob ${RUN}` } }), 0, 'rolled back');
    const lower = (await t.http.post('/api/accounting/bank-accounts').set(C.owner.auth).send({ name: `Lower ${RUN}`, currencyCode: 'usd' }).expect(201)).body;
    assert.equal(lower.currencyCode, 'USD');
  });

  it('a user account whose code equals a system key cannot capture automatic postings', async () => {
    const look = (await t.http.post('/api/accounting/accounts').set(C.owner.auth).send({ code: 'TAX_PAYABLE', name: `Lookalike ${RUN}`, type: 'LIABILITY' }).expect(201)).body;
    const tr = await t.prisma.taxRate.create({ data: { organizationId: C.orgId, name: `VAT ${RUN}`, ratePercent: '10' } });
    await t.http.post('/api/accounting/transactions').set(C.owner.auth).send({ type: 'INCOME', bankAccountId: C.bank, accountId: C.acc['4010'], amount: '110', taxRateId: tr.id, idempotencyKey: idem() }).expect(201);
    assert.equal((await net(C.orgId, look.id)).toFixed(4), '0.0000', 'lookalike untouched');
    assert.equal((await net(C.orgId, C.acc['2100'])).toFixed(4), '-10.0000', 'tax went to the system Tax Payable account');
  });

  it('amounts beyond the Decimal(19,4) column are rejected with 400, never a 500', async () => {
    const big = `1${'0'.repeat(15)}`; // 16 integer digits
    assert.equal((await journal({ date: today(), lines: [{ account: C.bankAccountId, debit: big }, { account: C.acc['3010'], credit: big }] }).expect(400)).body.code, 'VALIDATION_ERROR');
    const post = (path: string, body: Record<string, unknown>) => t.http.post(`/api/accounting/${path}`).set(C.owner.auth).send(body);
    await post('transactions', { type: 'INCOME', bankAccountId: C.bank, accountId: C.acc['4010'], amount: big }).expect(400);
    await post('transfers', { fromBankAccountId: C.bank, toBankAccountId: C.bank2, amount: '1', feeAmount: big }).expect(400);
    await post('bank-accounts', { name: `Big ${RUN}`, currencyCode: 'USD', openingBalance: big }).expect(400);
    await post('fixed-assets', { name: `Big ${RUN}`, purchaseDate: today(), purchaseCost: big, usefulLifeMonths: 12, assetAccountId: C.acc['1500'] }).expect(400);
    const max = '999999999999999.9999';
    await journal({ date: today(), lines: [{ account: C.bankAccountId, debit: max }, { account: C.acc['3010'], credit: max }] }).expect(201);
  });

  it('CSV exports survive account codes with quotes or line breaks and neutralise tab-prefixed formulas', async () => {
    const odd = (await t.http.post('/api/accounting/accounts').set(C.owner.auth).send({ code: 'Q"1\n2', name: `Odd ${RUN}`, type: 'EXPENSE' }).expect(201)).body;
    const gl = await t.http.get(`/api/accounting/reports/general-ledger?accountId=${odd.id}&from=${ym(-1)}-01&to=${today()}&format=csv`).set(C.owner.auth).expect(200);
    assert.match(String(gl.headers['content-disposition']), /^attachment; filename="[A-Za-z0-9._-]+"$/);
    const { toCsv } = await import('../src/accounting/reports.service.js');
    const csv = toCsv(['a'], [['\t=1+1'], ['\r@x'], ['\n=cmd'], ['=HYPERLINK("x")'], ['-5'], ['plain']]);
    assert.equal(csv, ['a', "'\t=1+1", '"\'\r@x"', '"\'\n=cmd"', '"\'=HYPERLINK(""x"")"', '-5', 'plain', ''].join('\r\n'));
  });

  it('a statement for a customer-and-supplier contact nets both ledgers with one sign; the portal view is receivables only and hides memos', async () => {
    const both = await t.prisma.contact.create({ data: { organizationId: C.orgId, name: `Both ${RUN}`, isCustomer: true, isSupplier: true } });
    // first line is a payable (a bill), then a receivable (an invoice): the old code took the sign from the first line only
    await journal({ date: '2020-04-01', memo: `internal bill note ${RUN}`, lines: [{ account: C.acc['6100'], debit: '40' }, { account: 'ACCOUNTS_PAYABLE', credit: '40', contactId: both.id }] }).expect(201);
    await journal({ date: '2020-04-02', memo: `internal invoice note ${RUN}`, lines: [{ account: 'ACCOUNTS_RECEIVABLE', debit: '100', contactId: both.id }, { account: C.acc['4010'], credit: '100' }] }).expect(201);
    const staff = (await t.http.get(`/api/accounting/reports/statement?contactId=${both.id}&from=2020-04-01&to=2020-04-30`).set(C.owner.auth).expect(200)).body;
    assert.deepEqual(staff.lines.map((l: { balance: string }) => l.balance), ['-40.0000', '60.0000'], 'they owe us 100 and we owe them 40: net 60');
    assert.equal(staff.closingBalance, '60.0000');
    assert.ok(staff.lines.some((l: { memo: string | null }) => l.memo?.includes('internal bill note')), 'staff keep the memos');

    const { ReportsService } = await import('../src/accounting/reports.service.js');
    const svc = new ReportsService(t.prisma as never);
    const portal = await svc.contactStatement(C.orgId, both.id, '2020-04-01', '2020-04-30', { portal: true });
    assert.equal(portal.lines.length, 1, 'only the receivable line');
    assert.equal(portal.lines[0]!.balance, '100.0000');
    assert.ok(portal.lines.every((l) => l.memo === null), 'internal memos never reach a customer');
  });
});
