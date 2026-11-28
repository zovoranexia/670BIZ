import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { permissionsForRole } from '@670biz/shared';
import { boot, DEMO, login, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
let accountant: Session;
let sales: Session;
let support: Session;
let portalClient: Session;
let superAdmin: Session;

before(async () => {
  t = await boot();
  [owner, accountant, sales, support, portalClient, superAdmin] = await Promise.all([
    login(t, DEMO.owner),
    login(t, DEMO.accountant),
    login(t, DEMO.sales),
    login(t, DEMO.support),
    login(t, DEMO.portalClient),
    login(t, DEMO.superAdmin),
  ]);
});
after(async () => {
  await t.close();
});

const dec4 = /^-?\d+\.\d{4}$/;

describe('GET /api/dashboard', () => {
  it('requires authentication and rejects customer-portal users', async () => {
    await t.http.get('/api/dashboard').expect(401);
    await t.http.get('/api/dashboard').set(portalClient.auth).expect(403);
  });

  it('returns ledger-derived finance figures as 4-dp decimal strings and a 12-month series', async () => {
    const res = await t.http.get('/api/dashboard').set(owner.auth).expect(200);
    const b = res.body;
    assert.match(b.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(b.currency, 'USD');
    for (const k of ['revenueMtd', 'expensesMtd', 'netProfitMtd', 'revenueYtd', 'expensesYtd', 'netProfitYtd', 'cashBalance', 'accountsReceivable', 'accountsPayable']) {
      assert.match(b.finance[k], dec4, `finance.${k} is a 4-dp decimal string`);
    }
    assert.equal(b.series.length, 12);
    assert.equal(b.series.at(-1).month, b.asOf.slice(0, 7), 'the series ends at the current month');
    assert.ok(Math.abs(Number(b.finance.revenueYtd) - Number(b.finance.expensesYtd) - Number(b.finance.netProfitYtd)) < 0.0001);
  });

  it('agrees with the accounting reports (YTD net income and bank balances)', async () => {
    const dash = (await t.http.get('/api/dashboard').set(owner.auth).expect(200)).body;
    const pnl = (await t.http.get(`/api/accounting/reports/profit-and-loss?from=${dash.fiscalYearStart}&to=${dash.asOf}`).set(owner.auth).expect(200)).body;
    assert.equal(Number(dash.finance.revenueYtd), Number(pnl.revenue.total));
    assert.equal(Number(dash.finance.expensesYtd), Number(pnl.expenses.total));
    const banks = (await t.http.get('/api/accounting/bank-accounts').set(owner.auth).expect(200)).body as { balance: string; isActive: boolean }[];
    const cash = banks.filter((x) => x.isActive).reduce((s, x) => s + Number(x.balance), 0);
    // The dashboard counts entries up to today, the bank list counts everything; the seed has no future-dated entries.
    assert.ok(banks.length > 0, 'the demo org has bank accounts');
    assert.ok(Math.abs(cash - Number(dash.finance.cashBalance)) < 0.0001, `cash ${cash} == dashboard ${dash.finance.cashBalance}`);
  });

  it('includes each section only for roles that hold its permission', async () => {
    const sections = { finance: 'report:read', invoices: 'invoice:read', bills: 'bill:read', pipeline: 'lead:read', tickets: 'ticket:read', lowStock: 'stock:read', activity: 'activity_log:read' } as const;
    const cases: [string, Session, 'ACCOUNTANT' | 'SALES_CRM' | 'SUPPORT_AGENT'][] = [
      ['accountant', accountant, 'ACCOUNTANT'],
      ['sales', sales, 'SALES_CRM'],
      ['support', support, 'SUPPORT_AGENT'],
    ];
    for (const [label, session, role] of cases) {
      const body = (await t.http.get('/api/dashboard').set(session.auth).expect(200)).body;
      const perms = new Set<string>(permissionsForRole(role));
      for (const [section, permission] of Object.entries(sections)) {
        if (!perms.has(permission)) assert.equal(body[section], undefined, `${label} must not receive "${section}" without ${permission}`);
      }
    }
  });

  it('never mixes organizations: the platform org sees its own numbers, not the demo org', async () => {
    const marker = await t.prisma.activityLog.create({ data: { organizationId: owner.orgId, userId: owner.userId, action: 'dashboard.test-marker', entityType: 'Test' } });
    try {
      const demo = (await t.http.get('/api/dashboard').set(owner.auth).expect(200)).body;
      assert.ok(demo.activity.some((a: { id: string }) => a.id === marker.id), 'the demo org sees its own newest activity');
      const platform = (await t.http.get('/api/dashboard').set(superAdmin.auth).expect(200)).body;
      assert.ok(!(platform.activity ?? []).some((a: { id: string }) => a.id === marker.id), 'the platform org never sees the demo org activity');
      for (const row of platform.activity ?? []) {
        const log = await t.prisma.activityLog.findUnique({ where: { id: row.id } });
        assert.equal(log?.organizationId, superAdmin.orgId);
      }
    } finally {
      await t.prisma.activityLog.delete({ where: { id: marker.id } });
    }
  });
});

describe('GET /api/search', () => {
  it('returns nothing for queries shorter than two characters', async () => {
    const res = await t.http.get('/api/search?q=a').set(owner.auth).expect(200);
    assert.deepEqual(res.body.items, []);
  });

  it('finds a customer by name with a backoffice href, and only within the caller organization', async () => {
    const contact = await t.prisma.contact.findFirstOrThrow({ where: { organizationId: owner.orgId, deletedAt: null } });
    const term = contact.name.slice(0, 4);
    const res = await t.http.get(`/api/search?q=${encodeURIComponent(term)}`).set(owner.auth).expect(200);
    const hit = res.body.items.find((i: { id: string }) => i.id === contact.id);
    assert.ok(hit, 'the contact is found');
    assert.equal(hit.href, `/app/crm/contacts/${contact.id}`);
    // Other tenant: same term never returns this contact.
    const other = await t.http.get(`/api/search?q=${encodeURIComponent(term)}`).set(superAdmin.auth).expect(200);
    assert.ok(!other.body.items.some((i: { id: string }) => i.id === contact.id));
  });

  it('only searches resources the caller may read', async () => {
    const invoice = await t.prisma.invoice.findFirstOrThrow({ where: { organizationId: owner.orgId } });
    const q = encodeURIComponent(invoice.number);
    const asOwner = (await t.http.get(`/api/search?q=${q}`).set(owner.auth).expect(200)).body.items;
    assert.ok(asOwner.some((i: { kind: string; id: string }) => i.kind === 'invoice' && i.id === invoice.id));
    const supportCanReadInvoices = new Set<string>(permissionsForRole('SUPPORT_AGENT')).has('invoice:read');
    const asSupport = (await t.http.get(`/api/search?q=${q}`).set(support.auth).expect(200)).body.items;
    if (!supportCanReadInvoices) assert.ok(!asSupport.some((i: { kind: string }) => i.kind === 'invoice'));
  });

  it('rejects customer-portal users and treats SQL-ish input as plain text', async () => {
    await t.http.get('/api/search?q=ab').set(portalClient.auth).expect(403);
    const res = await t.http.get(`/api/search?q=${encodeURIComponent("'; DROP TABLE \"Invoice\"; --")}`).set(owner.auth).expect(200);
    assert.deepEqual(res.body.items, []);
  });
});
