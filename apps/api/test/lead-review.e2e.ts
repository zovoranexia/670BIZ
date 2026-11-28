import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

/** Regression tests for fixes the lead wired across modules during the full code review. */
let t: TestApp;
let owner: Session;
const RUN = `lr${uid()}`;

before(async () => {
  t = await boot();
  owner = await login(t, DEMO.owner);
  // Heals a stray entry left by an earlier run of the test below that crashed before its cleanup.
  const stale = await t.prisma.journalEntry.findMany({
    where: { organizationId: owner.orgId, memo: { startsWith: 'INTERNAL-NOTE-lr' }, reversedBy: { is: null }, sourceType: 'MANUAL' },
    select: { id: true },
  });
  for (const e of stale) await t.http.post(`/api/accounting/journal/${e.id}/reverse`).set(owner.auth).send({ reason: 'test cleanup' });
});
after(async () => {
  await t.close();
});

describe('portal statement never exposes staff journal memos', () => {
  it('staff see the memo, the customer portal gets the same lines with memo = null', async () => {
    const portal = await t.http.post('/api/public/portal/demo/login').send({ email: DEMO.portalClient, password: PASSWORD }).expect(200);
    const auth = { Authorization: `Bearer ${portal.body.accessToken as string}` };
    const me = (await t.http.get('/api/portal/me').set(auth).expect(200)).body as { contacts: { id: string }[] };
    const contactId = me.contacts[0]!.id;

    const memo = `INTERNAL-NOTE-${RUN}: customer disputes, do not mention`;
    const today = new Date().toISOString().slice(0, 10);
    const posted = await t.http
      .post('/api/accounting/journal')
      .set(owner.auth)
      .send({ date: today, memo, lines: [{ account: 'ACCOUNTS_RECEIVABLE', debit: '1.0000', contactId }, { account: 'SALES_REVENUE', credit: '1.0000' }] })
      .expect(201);
    const entryId = posted.body.id as string;
    try {
      const staff = (await t.http.get(`/api/accounting/reports/statement?contactId=${contactId}&from=2020-01-01&to=${today}`).set(owner.auth).expect(200)).body as { lines: { memo: string | null }[] };
      assert.ok(staff.lines.some((l) => l.memo?.includes(`INTERNAL-NOTE-${RUN}`)), 'staff statement keeps the memo');

      const own = (await t.http.get(`/api/portal/statement?contactId=${contactId}&from=2020-01-01&to=${today}`).set(auth).expect(200)).body as { lines: { memo: string | null }[] };
      assert.ok(own.lines.length > 0, 'the customer still sees their ledger lines');
      assert.ok(own.lines.every((l) => l.memo === null), 'no memo reaches the customer');
      assert.ok(!JSON.stringify(own).includes(`INTERNAL-NOTE-${RUN}`), 'the memo text is nowhere in the portal response');
    } finally {
      // The demo organization is shared and other suites reconcile its receivables control account with its invoices:
      // never leave a stray receivable behind (the ledger is append-only, so net it out with a reversal).
      await t.http.post(`/api/accounting/journal/${entryId}/reverse`).set(owner.auth).send({ reason: 'test cleanup' });
    }
  });
});
