import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

/** Regression tests from the full code review of the Work module (kept separate from work.e2e.ts to stay fast). */
let t: TestApp;
const RUN = `zr${uid()}`;
let orgId: string;
let S: Session;

const get = (path: string) => t.http.get(`/api${path}`).set(S.auth);
const post = (path: string, body: unknown = {}) => t.http.post(`/api${path}`).set(S.auth).send(body as object);
const patch = (path: string, body: unknown) => t.http.patch(`/api${path}`).set(S.auth).send(body as object);

before(async () => {
  t = await boot();
  const slug = `workrev-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `Work review ${RUN}`, slug } });
  orgId = org.id;
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'SALES', 'CRM', 'WORK'].map((module) => ({ organizationId: org.id, module: module as never })) });
  const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
  const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'OWNER' as never } });
  const email = `owner-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `Owner ${RUN}`, passwordHash: hash } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: org.id, roleId: role.id, status: 'ACTIVE' } });
  S = await login(t, email, PASSWORD, slug);
});

after(async () => {
  try {
    await t.prisma.timeEntry.deleteMany({ where: { organizationId: orgId } });
    await t.prisma.project.deleteMany({ where: { organizationId: orgId } });
    await t.prisma.organization.delete({ where: { id: orgId } });
  } catch {
    /* best effort: leftovers are namespaced by RUN */
  }
  await t.close();
});

describe('Work review: calendar dates must be real days', () => {
  it('rejects 31 February (Date.parse would silently roll it over to 3 March) but accepts a leap day', async () => {
    for (const workDate of ['2031-02-31', '2031-04-31', '2031-02-29', '2031-13-01']) {
      const res = await post('/work/time-entries', { workDate, durationMinutes: 5 });
      assert.equal(res.status, 400, `${workDate} must be refused`);
      assert.equal(res.body.code, 'VALIDATION_ERROR');
    }
    const ok = await post('/work/time-entries', { workDate: '2032-02-29', durationMinutes: 5 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.workDate, '2032-02-29');

    assert.equal((await post('/work/projects', { name: `${RUN} bad dates`, startDate: '2031-06-31' })).status, 400);
    assert.equal((await post('/work/tasks', { title: `${RUN} bad due`, dueDate: '2031-02-30' })).status, 400);
    assert.equal((await get('/work/calendar?from=2031-02-31&to=2031-03-05')).status, 400);
    assert.equal((await get('/work/timesheets/week?weekStart=2031-02-30')).status, 400);
    assert.equal((await post('/work/calendar/events', { title: `${RUN} ev`, allDay: true, startDate: '2031-02-31' })).status, 400);
  });
});

describe('Work review: projects', () => {
  it('a fixed-price project needs a real price: an explicit null is refused like a missing one', async () => {
    const res = await post('/work/projects', { name: `${RUN} fixed`, billingType: 'FIXED_PRICE', fixedPrice: null });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'FIXED_PRICE_REQUIRED');
    const ok = await post('/work/projects', { name: `${RUN} fixed ok`, billingType: 'FIXED_PRICE', fixedPrice: '1500.25' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.fixedPrice, '1500.2500');
    // and it cannot be nulled afterwards either
    assert.equal((await patch(`/work/projects/${ok.body.id}`, { fixedPrice: null })).body.code, 'FIXED_PRICE_REQUIRED');
  });
});
