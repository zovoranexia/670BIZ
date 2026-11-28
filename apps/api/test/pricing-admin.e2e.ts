import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { buildCatalog, estimate } from '@670biz/shared';
import { boot, DEMO, login, uid, type Session, type TestApp } from './helpers.js';

/**
 * The pricing admin (Platform > Pricing) is the single source of truth: whatever it holds is what the website
 * lists, what the estimator quotes and what checkout, quote requests and renewals charge.
 *
 * The database is shared with the other suites and plans that received orders can never be deleted, so this suite
 * never touches the seeded catalog and never piles up leftovers: plans/add-ons that must be ordered from have FIXED
 * keys (found and reused on every run, sorted last, taken off sale at the end); everything else is deleted again.
 */
let t: TestApp;
let admin: Session;
const fixedPlanIds: string[] = [];
const fixedAddonIds: string[] = [];

const buyer = (extra: Record<string, unknown> = {}) => ({ companyName: 'Pricing Admin Lda', contactName: 'Pat Buyer', email: `pa-${uid()}@example.test`, country: 'tl', ...extra });
const adminPost = (url: string, body: unknown) => t.http.post(url).set(admin.auth).send(body as object);
const setPrice = (planId: string, kind: string, amount: string | number) => adminPost(`/api/licensing/pricing/plans/${planId}/prices`, { kind, amount });
const planRow = async (key: string) => ((await t.http.get('/api/licensing/pricing/plans').set(admin.auth).expect(200)).body as { key: string; missing: string[] }[]).find((p) => p.key === key);
const isPublic = async (key: string) => (await t.http.get('/api/public/plans').expect(200)).body.plans.some((p: { key: string }) => p.key === key);

/** Reuses the plan of this key from an earlier run (back on sale), or creates it. Prices are set by the caller. */
async function fixedPlan(key: string, model: 'PERPETUAL_LICENSE' | 'MANAGED_HYBRID', extra: Record<string, unknown> = {}) {
  const found = await t.prisma.pricingPlan.findFirst({ where: { organizationId: admin.orgId, key } });
  const body = { name: '(test) Pricing admin', sortOrder: 10_000, isActive: true, ...extra };
  const res = found ? await t.http.patch(`/api/licensing/pricing/plans/${found.id}`).set(admin.auth).send(body).expect(200) : await adminPost('/api/licensing/pricing/plans', { key, model, ...body }).expect(201);
  fixedPlanIds.push(res.body.id);
  return res.body as { id: string; key: string };
}
/** A plan nobody orders from: created, checked and removed within the test. */
async function throwawayPlan(model: 'PERPETUAL_LICENSE' | 'MANAGED_HYBRID') {
  const key = `pa-tmp-${uid()}`;
  const res = await adminPost('/api/licensing/pricing/plans', { key, model, name: '(test) throwaway', sortOrder: 10_000 }).expect(201);
  return { id: res.body.id as string, key };
}
async function removePlan(id: string) {
  const prices = await t.prisma.pricingPrice.findMany({ where: { planId: id }, select: { id: true } });
  for (const p of prices) await t.http.delete(`/api/licensing/pricing/prices/${p.id}`).set(admin.auth).expect(200);
  await t.http.delete(`/api/licensing/pricing/plans/${id}`).set(admin.auth).expect(200);
}
async function invoiceTotal(orderNumber: string) {
  const o = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: orderNumber }, include: { invoice: true } });
  return { order: o.total.toFixed(2), invoice: o.invoice!.total.toFixed(2) };
}
/** The catalog exactly as the website builds it from the public endpoint. */
async function webCatalog() {
  const p = (await t.http.get('/api/public/plans').expect(200)).body;
  return buildCatalog(p.plans, p.addons).catalog;
}

before(async () => {
  t = await boot();
  admin = await login(t, DEMO.superAdmin);
});
after(async () => {
  // Orders keep these from being deleted, so take them off sale.
  await t.prisma.pricingPlan.updateMany({ where: { id: { in: fixedPlanIds } }, data: { isActive: false } });
  await t.prisma.pricingAddon.updateMany({ where: { id: { in: fixedAddonIds } }, data: { isActive: false } });
  await t.close();
});

describe('pricing admin drives what is sold', () => {
  it('a plan is only offered once it has its required prices', async () => {
    const plan = await throwawayPlan('PERPETUAL_LICENSE');
    assert.equal((await t.http.post('/api/public/orders').send(buyer({ planKey: plan.key })).expect(400)).body.code, 'PLAN_NOT_PRICED');
    assert.ok(!(await isPublic(plan.key)));
    assert.deepEqual((await planRow(plan.key))?.missing, ['LICENSE_ONE_TIME']);
    await setPrice(plan.id, 'LICENSE_ONE_TIME', '10').expect(200);
    assert.deepEqual((await planRow(plan.key))?.missing, []);
    assert.ok(await isPublic(plan.key));
    await removePlan(plan.id);
  });

  it('checkout and quote requests charge the admin price; edits apply to new orders only', async () => {
    const plan = await fixedPlan('zz-test-perp', 'PERPETUAL_LICENSE', { maxInstallations: 2 });
    await setPrice(plan.id, 'LICENSE_ONE_TIME', '123.45').expect(200);
    const pub = (await t.http.get('/api/public/plans').expect(200)).body.plans.find((p: { key: string }) => p.key === plan.key);
    assert.equal(pub.prices.find((p: { kind: string }) => p.kind === 'LICENSE_ONE_TIME').amountCents, 12_345);

    const first = await t.http.post('/api/public/orders').send(buyer({ planKey: plan.key })).expect(201);
    assert.deepEqual(await invoiceTotal(first.body.orderNumber), { order: '123.45', invoice: '123.45' });

    // Lowering the price: the next order is cheaper, the earlier invoice keeps the price it was sold at.
    await setPrice(plan.id, 'LICENSE_ONE_TIME', '99.5').expect(200);
    const second = await t.http.post('/api/public/orders').send(buyer({ planKey: plan.key })).expect(201);
    assert.deepEqual(await invoiceTotal(second.body.orderNumber), { order: '99.50', invoice: '99.50' });
    assert.deepEqual(await invoiceTotal(first.body.orderNumber), { order: '123.45', invoice: '123.45' });

    const q = await t.http.post('/api/public/quote-requests').send({ ...buyer({ planKey: plan.key }), interval: 'ANNUAL', userCount: 0 }).expect(201);
    const row = await t.prisma.b2BQuoteRequest.findFirstOrThrow({ where: { number: q.body.reference } });
    assert.equal(row.estimatedSetupFee.toFixed(2), '99.50');

    // Off sale: no longer orderable.
    await t.http.patch(`/api/licensing/pricing/plans/${plan.id}`).set(admin.auth).send({ isActive: false }).expect(200);
    assert.equal((await t.http.post('/api/public/orders').send(buyer({ planKey: plan.key })).expect(400)).body.code, 'UNKNOWN_PLAN');
  });

  it('a managed plan needs its included-user count; the website estimate equals the invoice', async () => {
    const tmp = await throwawayPlan('MANAGED_HYBRID');
    await setPrice(tmp.id, 'SETUP_FEE', '400').expect(200);
    await setPrice(tmp.id, 'HOSTING_MONTHLY', '60').expect(200);
    await setPrice(tmp.id, 'HOSTING_ANNUAL', '600').expect(200);
    // Without includedUsers every user would be billed as an extra block: refuse instead.
    assert.equal((await t.http.post('/api/public/orders').send(buyer({ planKey: tmp.key, interval: 'ANNUAL' })).expect(400)).body.code, 'PLAN_NOT_PRICED');
    assert.deepEqual((await planRow(tmp.key))?.missing, ['INCLUDED_USERS']);
    assert.ok(!(await isPublic(tmp.key)));
    await t.http.patch(`/api/licensing/pricing/plans/${tmp.id}`).set(admin.auth).send({ includedUsers: 10 }).expect(200);
    assert.ok(await isPublic(tmp.key));
    await removePlan(tmp.id);

    const plan = await fixedPlan('zz-test-man', 'MANAGED_HYBRID', { includedUsers: 10 });
    await setPrice(plan.id, 'SETUP_FEE', '400').expect(200);
    await setPrice(plan.id, 'HOSTING_MONTHLY', '60').expect(200);
    await setPrice(plan.id, 'HOSTING_ANNUAL', '600').expect(200);

    // A new add-on, counted per day, created in the admin.
    const akey = 'zz-test-day';
    const existing = await t.prisma.pricingAddon.findFirst({ where: { organizationId: admin.orgId, key: akey } });
    const addonBody = { name: '(test) Workshop day', amount: '80.25', unit: 'per day', appliesTo: 'MANAGED_HYBRID', isActive: true, sortOrder: 10_000 };
    const addon = existing
      ? (await t.http.patch(`/api/licensing/pricing/addons/${existing.id}`).set(admin.auth).send(addonBody).expect(200)).body
      : (await adminPost('/api/licensing/pricing/addons', { key: akey, ...addonBody }).expect(201)).body;
    fixedAddonIds.push(addon.id);

    const input = { planKey: plan.key, interval: 'ANNUAL' as const, userCount: 45, addons: { [akey]: 3 } };
    const expected = estimate(input, await webCatalog());
    const co = await t.http.post('/api/public/orders').send(buyer(input)).expect(201);
    // Invoiced now: setup + add-ons + the FIRST hosting period (billed in advance); the hosting subscription's own invoice starts one period later.
    assert.equal(expected.oneTimeCents, 40_000 + 3 * 8_025);
    // 45 users, 10 included: 35 extra = 2 blocks of 25 at 20% of the monthly 60.00 x 10 months = 120.00 each, on top of 600.00.
    assert.equal(expected.recurringCents, 60_000 + 2 * 12_000);
    assert.equal(expected.dueNowCents, expected.oneTimeCents + expected.recurringCents);
    assert.deepEqual(await invoiceTotal(co.body.orderNumber), { order: (expected.dueNowCents / 100).toFixed(2), invoice: (expected.dueNowCents / 100).toFixed(2) });

    const q = await t.http.post('/api/public/quote-requests').send(buyer(input)).expect(201);
    const row = await t.prisma.b2BQuoteRequest.findFirstOrThrow({ where: { number: q.body.reference } });
    assert.equal(row.estimatedHostingFee.toFixed(2), (expected.recurringCents / 100).toFixed(2));
    assert.equal(row.estimatedSetupFee.toFixed(2), (expected.oneTimeCents / 100).toFixed(2));
  });

  it('the renewal invoice uses the renewal price currently set in the admin', async () => {
    const plan = await fixedPlan('zz-test-ren', 'PERPETUAL_LICENSE', { maxInstallations: 1 });
    await setPrice(plan.id, 'LICENSE_ONE_TIME', '50').expect(200);
    await setPrice(plan.id, 'SUPPORT_RENEWAL_ANNUAL', '12.5').expect(200);

    const email = `pa-ren-${uid()}@example.test`;
    const password = `Zq7!${uid()}Lm4x`;
    await t.http.post('/api/auth/register').send({ name: 'Renewal Buyer', company: `Renewal ${uid()} Lda`, email, password, locale: 'en' }).expect(201);
    const session = await login(t, email, password);
    const co = await t.http.post('/api/public/orders').send(buyer({ planKey: plan.key, email })).expect(201);
    const view = await t.http.get(`/api/public/pay/${co.body.payToken}`).expect(200);
    const method = view.body.methods.find((m: { provider: string }) => m.provider === 'BANK_TRANSFER');
    const pay = await t.http.post(`/api/public/pay/${co.body.payToken}/pay`).send({ configId: method.id }).expect(200);
    await t.http.post(`/api/gateways/transactions/${pay.body.transactionId}/confirm`).set(admin.auth).send({}).expect(200);
    const license = await t.prisma.license.findFirstOrThrow({ where: { originOrder: { number: co.body.orderNumber } } });

    const renew = await t.http.post(`/api/client-hub/licenses/${license.id}/renew`).set(session.auth).expect(201);
    assert.deepEqual(await invoiceTotal(renew.body.orderNumber), { order: '12.50', invoice: '12.50' });
  });

  it('the admin refuses prices and add-ons the estimator cannot bill', async () => {
    const perp = await throwawayPlan('PERPETUAL_LICENSE');
    const bad = (amount: string | number, kind = 'LICENSE_ONE_TIME') => setPrice(perp.id, kind, amount);
    await bad('0').expect(400);
    await bad('-5').expect(400);
    await bad('10.123').expect(400);
    await bad('12345678').expect(400);
    assert.equal((await bad('99', 'SETUP_FEE').expect(400)).body.code, 'PRICE_KIND_NOT_ALLOWED');
    await bad('99').expect(200);
    await removePlan(perp.id);

    const addon = (extra: Record<string, unknown>) => adminPost('/api/licensing/pricing/addons', { key: `pa-ad-${uid()}`, name: '(test) validation', amount: '10', sortOrder: 10_000, ...extra });
    await addon({ unit: 'per fortnight' }).expect(400);
    await addon({ kind: 'RECURRING_MONTHLY' }).expect(400);
    await addon({ amount: '0' }).expect(400);
    await addon({ currencyCode: 'EUR' }).expect(400);
    const ok = (await addon({ unit: 'per year', kind: 'RECURRING_ANNUAL' }).expect(201)).body;
    await t.http.delete(`/api/licensing/pricing/addons/${ok.id}`).set(admin.auth).expect(200);
  });
});
