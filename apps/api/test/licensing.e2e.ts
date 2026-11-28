import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { License } from '@prisma/client';
import { estimate } from '@670biz/shared';
import { boot, DEMO, login, uid, type Session, type TestApp } from './helpers.js';

// The release root must be set before the first app boot (env is read once).
const RELEASES_ROOT = await mkdtemp(join(tmpdir(), '670biz-releases-'));
process.env.RELEASES_PATH = RELEASES_ROOT;

const { CryptoService } = await import('../src/common/crypto.service.js');
const { DomainEvents } = await import('../src/events/domain-events.js');
const { ProvisioningService } = await import('../src/licensing/provisioning.service.js');
const { normalizeDomain } = await import('../src/licensing/licensing.util.js');
const { addMonthsClamped, nextRun } = await import('../src/invoicing/recurring.service.js');

const HYBRID_CLIENT = 'hybridclient@670biz.test';
const DAY = 86_400_000;
const GENERIC_INVALID = { valid: false, reason: 'INVALID_LICENSE' };

let t: TestApp;
let admin: Session;
let hubClient: Session;
let hybridClient: Session;
let platformId: string;
let crypto: InstanceType<typeof CryptoService>;
let webhookEndpointId: string;

interface Buyer {
  email: string;
  session: Session;
}
interface Bought {
  buyer: Buyer;
  order: { orderNumber: string; invoiceNumber: string; payToken: string };
  license: License;
}

before(async () => {
  t = await boot();
  [admin, hubClient, hybridClient] = await Promise.all([login(t, DEMO.superAdmin), login(t, DEMO.hubClient), login(t, HYBRID_CLIENT)]);
  platformId = (await t.prisma.organization.findFirstOrThrow({ where: { isPlatformOwner: true } })).id;
  assert.equal(admin.orgId, platformId, 'the super admin works inside the platform organization');
  crypto = t.app.get(CryptoService);
  // Captures outgoing webhooks (deliveries are rows; nothing is sent to this address).
  webhookEndpointId = (await t.prisma.webhookEndpoint.create({ data: { organizationId: platformId, url: 'http://127.0.0.1:9/licensing-test', secretCiphertext: 'test', events: ['license.issued', 'license.revoked', 'hosting.status_changed'] } })).id;
});

after(async () => {
  await t.prisma.webhookEndpoint.delete({ where: { id: webhookEndpointId } }).catch(() => undefined);
  await t.close();
  await rm(RELEASES_ROOT, { recursive: true, force: true });
});

// ------------------------------------------------------------------ helpers

/** A CLIENT login (+ customer Contact with the same email), exactly what /auth/register creates. */
async function registerBuyer(prefix = 'buyer'): Promise<Buyer> {
  const email = `${prefix}-${uid()}@example.test`;
  const password = `Zq7!${uid()}Lm4x`;
  await t.http.post('/api/auth/register').send({ name: 'Test Buyer', company: `Buyer ${uid()} Lda`, email, password, locale: 'en' }).expect(201);
  return { email, session: await login(t, email, password) };
}

const checkoutBody = (email: string, extra: Record<string, unknown> = {}) => ({
  companyName: 'Checkout Test Lda', contactName: 'Pat Buyer', email, country: 'tl', planKey: 'perpetual-standard', ...extra,
});

async function payAndConfirm(token: string) {
  const view = await t.http.get(`/api/public/pay/${token}`).expect(200);
  const method = view.body.methods.find((m: { provider: string }) => m.provider === 'BANK_TRANSFER');
  assert.ok(method, 'bank transfer is offered on the pay page');
  const pay = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: method.id }).expect(200);
  const confirm = await t.http.post(`/api/gateways/transactions/${pay.body.transactionId}/confirm`).set(admin.auth).send({}).expect(200);
  return { transactionId: pay.body.transactionId as string, confirm: confirm.body as { created: boolean; paymentId: string } };
}

async function buyPerpetual(opts: { addons?: Record<string, number>; planKey?: string } = {}): Promise<Bought> {
  const buyer = await registerBuyer();
  const res = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email, { planKey: opts.planKey ?? 'perpetual-standard', addons: opts.addons })).expect(201);
  await payAndConfirm(res.body.payToken);
  const license = await t.prisma.license.findFirstOrThrow({ where: { originOrder: { number: res.body.orderNumber } } });
  return { buyer, order: res.body, license };
}

const withinMs = (actual: Date, expected: number, tol = 120_000) => Math.abs(actual.getTime() - expected) <= tol;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const todayUtc = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);

// ================================================================== public catalog + quote requests

describe('public plans and quote requests', () => {
  it('GET /public/plans lists active plans, prices and add-ons without authentication', async () => {
    const res = await t.http.get('/api/public/plans').expect(200);
    const keys = res.body.plans.map((p: { key: string }) => p.key);
    for (const k of ['perpetual-standard', 'perpetual-enterprise', 'managed-business', 'managed-enterprise']) assert.ok(keys.includes(k), `plan ${k}`);
    const std = res.body.plans.find((p: { key: string }) => p.key === 'perpetual-standard');
    const lic = std.prices.find((p: { kind: string }) => p.kind === 'LICENSE_ONE_TIME');
    assert.equal(lic.amountCents, 149_000);
    assert.equal(lic.amount, '1490.00');
    assert.equal(lic.currencyCode, 'USD');
    assert.ok(res.body.addons.some((a: { key: string; amountCents: number }) => a.key === 'extra-installation' && a.amountCents === 49_000));
    assert.ok(!JSON.stringify(res.body).includes('organizationId'), 'no internal ids are leaked');
  });

  it('a quote request is repriced on the server; tampered totals are ignored', async () => {
    const email = `quote-${uid()}@example.test`;
    const res = await t.http.post('/api/public/quote-requests').send({
      planKey: 'managed-business', interval: 'ANNUAL', userCount: 60, addons: { 'data-migration': 1, 'staff-training': 2 },
      companyName: 'Quote Co', contactName: 'Q Person', email, country: 'tl', selectedModules: ['ACCOUNTING', 'POS'], message: 'Hello',
      // tampering attempts:
      total: 1, estimatedSetupFee: '0.01', estimatedHostingFee: 0, estimateBreakdown: { fake: true }, oneTimeCents: 1, status: 'WON',
    }).expect(201);
    assert.match(res.body.reference, /^QR-\d+$/);

    const row = await t.prisma.b2BQuoteRequest.findFirstOrThrow({ where: { organizationId: platformId, number: res.body.reference } });
    const est = estimate({ planKey: 'managed-business', interval: 'ANNUAL', userCount: 60, addons: { 'data-migration': 1, 'staff-training': 2 } });
    assert.equal(row.estimatedSetupFee.toFixed(2), (est.oneTimeCents / 100).toFixed(2));
    assert.equal(row.estimatedHostingFee.toFixed(2), (est.recurringCents / 100).toFixed(2));
    assert.equal(row.estimatedSetupFee.toFixed(2), '1340.00');
    assert.equal(row.status, 'NEW');
    assert.deepEqual(row.addonKeys.sort(), ['data-migration', 'staff-training']);
    assert.ok(row.needsDataMigration && row.needsTraining && !row.needsGatewayIntegration);
    const bd = row.estimateBreakdown as { computedBy: string; oneTimeCents: number; fake?: boolean };
    assert.equal(bd.computedBy, 'server');
    assert.equal(bd.oneTimeCents, est.oneTimeCents);
    assert.equal(bd.fake, undefined);
    const mail = await t.prisma.emailLog.findMany({ where: { entityType: 'B2BQuoteRequest', entityId: row.id, toEmail: email } });
    assert.equal(mail.length, 1, 'a confirmation email is queued');
  });

  it('rejects unknown plans/add-ons and add-ons that do not apply to the plan model', async () => {
    const base = { companyName: 'Quote Co', contactName: 'Q Person', email: `quote-${uid()}@example.test` };
    assert.equal((await t.http.post('/api/public/quote-requests').send({ ...base, planKey: 'nope' }).expect(400)).body.code, 'UNKNOWN_PLAN');
    assert.equal((await t.http.post('/api/public/quote-requests').send({ ...base, planKey: 'managed-business', addons: { bogus: 1 } }).expect(400)).body.code, 'UNKNOWN_ADDON');
    assert.equal((await t.http.post('/api/public/quote-requests').send({ ...base, planKey: 'managed-business', addons: { 'extra-installation': 1 } }).expect(400)).body.code, 'ADDON_NOT_APPLICABLE');
    assert.equal((await t.http.post('/api/public/quote-requests').send({ ...base, email: 'not-an-email' }).expect(400)).body.code, 'VALIDATION_ERROR');
  });
});

// ================================================================== checkout

describe('checkout', () => {
  it('creates an order, an issued invoice and a pay token; recomputes the price server-side', async () => {
    const buyer = await registerBuyer();
    const res = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email, {
      addons: { 'extra-installation': 1, 'priority-support': 1 }, domain: 'HTTPS://ERP.Buyer.example/path', paymentMethod: 'BANK_TRANSFER', total: 1, subtotal: 1, amount: '0.01',
    })).expect(201);
    assert.match(res.body.orderNumber, /^ORD-\d+$/);
    assert.match(res.body.invoiceNumber, /^INV-\d+$/);
    assert.ok(res.body.payToken.length >= 20);

    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { organizationId: platformId, number: res.body.orderNumber }, include: { items: true, invoice: true, contact: true } });
    assert.equal(order.status, 'PENDING_PAYMENT');
    assert.equal(order.kind, 'NEW');
    assert.equal(order.total.toFixed(2), '2280.00', '1490 + 490 + 300, whatever the client sent');
    assert.equal(order.invoice!.total.toFixed(2), '2280.00');
    assert.equal(order.invoice!.status, 'SENT');
    assert.equal(order.invoice!.source, 'LICENSE_ORDER');
    assert.equal(order.invoice!.reference, order.number);
    assert.equal(order.invoice!.number, res.body.invoiceNumber);
    assert.equal(order.contact.email, buyer.email);
    assert.equal(order.items.length, 3);
    assert.equal((JSON.parse(order.customerNotes!) as { domain: string }).domain, 'erp.buyer.example');

    const view = await t.http.get(`/api/public/pay/${res.body.payToken}`).expect(200);
    assert.equal(view.body.invoice.number, res.body.invoiceNumber);
    assert.equal(Number(view.body.invoice.total), 2280);
  });

  it('finds the existing customer by email instead of duplicating it', async () => {
    const buyer = await registerBuyer();
    const a = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email)).expect(201);
    const b = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email.toUpperCase())).expect(201);
    assert.notEqual(a.body.orderNumber, b.body.orderNumber, 'no key: two distinct orders');
    const contacts = await t.prisma.contact.count({ where: { organizationId: platformId, email: { equals: buyer.email, mode: 'insensitive' } } });
    assert.equal(contacts, 1);
    const orders = await t.prisma.licenseOrder.count({ where: { organizationId: platformId, contact: { email: buyer.email } } });
    assert.equal(orders, 2);
  });

  it('a new email creates exactly one customer Contact', async () => {
    const email = `fresh-${uid()}@example.test`;
    await t.http.post('/api/public/orders').send(checkoutBody(email)).expect(201);
    await t.http.post('/api/public/orders').send(checkoutBody(email)).expect(201);
    assert.equal(await t.prisma.contact.count({ where: { organizationId: platformId, email } }), 1);
  });

  it('an Idempotency-Key makes retries (even concurrent ones) return the same order', async () => {
    const email = `idem-${uid()}@example.test`;
    const key = `key-${uid()}-${uid()}`;
    const first = await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email)).expect(201);
    const retry = await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email)).expect(201);
    assert.deepEqual(retry.body, first.body);

    const key2 = `key-${uid()}-${uid()}`;
    const burst = await Promise.all([1, 2, 3, 4].map(() => t.http.post('/api/public/orders').set('Idempotency-Key', key2).send(checkoutBody(email))));
    for (const r of burst) assert.equal(r.status, 201);
    assert.equal(new Set(burst.map((r) => r.body.orderNumber)).size, 1, 'concurrent retries collapse into one order');
    assert.equal(await t.prisma.licenseOrder.count({ where: { organizationId: platformId, contact: { email } } }), 2, 'one order per distinct key');

    const reused = await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(`other-${uid()}@example.test`)).expect(409);
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED');
    await t.http.post('/api/public/orders').set('Idempotency-Key', 'short').send(checkoutBody(email)).expect(400);
  });

  it('rejects unknown plans, unknown add-ons, add-ons for the wrong model and bad domains', async () => {
    const email = `bad-${uid()}@example.test`;
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(email, { planKey: 'does-not-exist' })).expect(400)).body.code, 'UNKNOWN_PLAN');
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(email, { addons: { ghost: 1 } })).expect(400)).body.code, 'UNKNOWN_ADDON');
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(email, { planKey: 'managed-business', addons: { 'extra-installation': 1 } })).expect(400)).body.code, 'ADDON_NOT_APPLICABLE');
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(email, { addons: { 'brand-customization': 1 } })).expect(400)).body.code, 'ADDON_NOT_APPLICABLE');
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(email, { domain: 'not a domain!' })).expect(400)).body.code, 'INVALID_DOMAIN');
    assert.equal(await t.prisma.contact.count({ where: { organizationId: platformId, email } }), 0, 'nothing is created for rejected requests');
  });
});

// ================================================================== provisioning

describe('perpetual license provisioning', () => {
  let bought: Bought;

  it('paying through the real gateway path provisions exactly one signed license', async () => {
    const buyer = await registerBuyer();
    const co = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email, { addons: { 'extra-installation': 2 } })).expect(201);
    const paid = await payAndConfirm(co.body.payToken);
    assert.equal(paid.confirm.created, true);

    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: co.body.orderNumber }, include: { invoice: true } });
    assert.equal(order.invoice!.status, 'PAID');
    assert.equal(order.status, 'ACTIVE');
    assert.ok(order.provisionedAt && order.paidAt);

    const licenses = await t.prisma.license.findMany({ where: { originOrderId: order.id } });
    assert.equal(licenses.length, 1);
    const lic = licenses[0]!;
    assert.match(lic.key, /^670B-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(lic.status, 'ACTIVE');
    assert.equal(lic.maxInstallations, 3, 'plan (1) + 2 purchased extra installations');
    assert.equal(lic.contactId, order.contactId);
    const expectedSig = crypto.licenseSignature([lic.key, lic.contactId, 'perpetual-standard', lic.issuedAt.toISOString(), lic.maxInstallations]);
    assert.equal(lic.signature, expectedSig);
    assert.ok(withinMs(lic.updatesUntil, addMonthsClamped(lic.issuedAt, 12).getTime(), 1000));
    assert.equal(lic.supportUntil.getTime(), lic.updatesUntil.getTime());

    assert.equal((await t.prisma.emailLog.findMany({ where: { templateKey: 'license.issued', entityId: lic.id } })).length, 1, 'license email queued once');
    const hooks = await t.prisma.webhookDelivery.findMany({ where: { endpointId: webhookEndpointId, event: 'license.issued', eventId: `license.issued:${lic.id}` } });
    assert.equal(hooks.length, 1, 'license.issued webhook emitted once');
    assert.ok(!JSON.stringify(hooks[0]!.payload).includes(lic.key), 'the license key is not put into webhook payloads');
    assert.ok(await t.prisma.jobLog.findFirst({ where: { queue: 'provisioning', status: 'COMPLETED', payload: { path: ['orderId'], equals: order.id } } }), 'provisioning is recorded in JobLog');

    // the customer sees it in their hub
    const list = await t.http.get('/api/client-hub/licenses').set(buyer.session.auth).expect(200);
    assert.equal(list.body.meta.total, 1);
    assert.equal(list.body.items[0].key, lic.key);
    assert.equal(list.body.items[0].updatesActive, true);

    // replaying the confirmation, and re-delivering the event, never double-provisions
    const replay = await t.http.post(`/api/gateways/transactions/${paid.transactionId}/confirm`).set(admin.auth).send({}).expect(200);
    assert.equal(replay.body.created, false);
    const events = t.app.get(DomainEvents);
    for (let i = 0; i < 2; i++) await events.emit('invoice.paid', { organizationId: platformId, invoiceId: order.invoiceId!, paymentId: paid.confirm.paymentId });
    assert.equal(await t.prisma.license.count({ where: { originOrderId: order.id } }), 1);
    assert.equal((await t.prisma.emailLog.findMany({ where: { templateKey: 'license.issued', entityId: lic.id } })).length, 1);

    // and concurrent provisioning attempts collapse too
    const svc = t.app.get(ProvisioningService);
    await Promise.all([svc.provision(platformId, order.id), svc.provision(platformId, order.id), svc.provision(platformId, order.id)]);
    assert.equal(await t.prisma.license.count({ where: { originOrderId: order.id } }), 1);
  });

  it('a provisioning failure never fails the payment, is logged, and staff can retry', async () => {
    const buyer = await registerBuyer();
    const co = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email)).expect(201);
    const svc = t.app.get(ProvisioningService);
    const original = svc.provision.bind(svc);
    svc.provision = async () => {
      throw new Error('simulated provisioning outage');
    };
    try {
      const paid = await payAndConfirm(co.body.payToken); // confirm still answers 200
      assert.equal(paid.confirm.created, true);
    } finally {
      svc.provision = original;
    }
    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: co.body.orderNumber }, include: { invoice: true } });
    assert.equal(order.invoice!.status, 'PAID', 'the money was recorded');
    assert.equal(order.status, 'PAID');
    assert.equal(await t.prisma.license.count({ where: { originOrderId: order.id } }), 0);
    const failed = await t.prisma.jobLog.findFirst({ where: { queue: 'provisioning', status: 'FAILED', payload: { path: ['orderId'], equals: order.id } } });
    assert.ok(failed ?? (await t.prisma.jobLog.findFirst({ where: { queue: 'provisioning', status: 'FAILED', payload: { path: ['invoiceId'], equals: order.invoiceId! } } })), 'failure recorded in JobLog');

    const retry = await t.http.post(`/api/licensing/orders/${order.id}/provision`).set(admin.auth).send({}).expect(200);
    assert.equal(retry.body.status, 'provisioned');
    assert.equal(await t.prisma.license.count({ where: { originOrderId: order.id } }), 1);
    const again = await t.http.post(`/api/licensing/orders/${order.id}/provision`).set(admin.auth).send({}).expect(200);
    assert.equal(again.body.status, 'already_provisioned');
  });

  it('staff can manually issue a license (needs force while the invoice is unpaid) exactly once', async () => {
    const buyer = await registerBuyer();
    const co = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email)).expect(201);
    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: co.body.orderNumber } });
    const blocked = await t.http.post(`/api/licensing/orders/${order.id}/issue-license`).set(admin.auth).send({}).expect(409);
    assert.equal(blocked.body.code, 'ORDER_NOT_PAID');
    const ok = await t.http.post(`/api/licensing/orders/${order.id}/issue-license`).set(admin.auth).send({ force: true }).expect(200);
    assert.equal(ok.body.status, 'provisioned');
    const again = await t.http.post(`/api/licensing/orders/${order.id}/issue-license`).set(admin.auth).send({ force: true }).expect(200);
    assert.equal(again.body.status, 'already_provisioned');
    assert.equal(await t.prisma.license.count({ where: { originOrderId: order.id } }), 1);
  });

  it('a renewal order extends updates and support by 12 months from max(now, current end), once', async () => {
    bought = await buyPerpetual();
    const lic = bought.license;
    const past = new Date(Date.now() - 30 * DAY);
    const soon = new Date(Date.now() + 10 * DAY);
    await t.prisma.license.update({ where: { id: lic.id }, data: { updatesUntil: past, supportUntil: soon } });

    const renew = await t.http.post(`/api/client-hub/licenses/${lic.id}/renew`).set(bought.buyer.session.auth).expect(201);
    assert.match(renew.body.orderNumber, /^ORD-/);
    const again = await t.http.post(`/api/client-hub/licenses/${lic.id}/renew`).set(bought.buyer.session.auth).expect(201);
    assert.equal(again.body.orderNumber, renew.body.orderNumber, 'an open renewal is reused');

    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: renew.body.orderNumber }, include: { invoice: true } });
    assert.equal(order.kind, 'RENEWAL');
    assert.equal(order.licenseId, lic.id);
    assert.equal(order.total.toFixed(2), '299.00');

    const paid = await payAndConfirm(renew.body.payToken);
    const after = await t.prisma.license.findUniqueOrThrow({ where: { id: lic.id } });
    assert.ok(withinMs(after.updatesUntil, addMonthsClamped(new Date(), 12).getTime(), 5 * 60_000), 'expired updates renew from today');
    assert.ok(withinMs(after.supportUntil, addMonthsClamped(soon, 12).getTime(), 5 * 60_000), 'still-valid support extends from its current end');
    assert.equal((await t.prisma.licenseOrder.findUniqueOrThrow({ where: { id: order.id } })).status, 'ACTIVE');
    assert.equal(await t.prisma.license.count({ where: { originOrderId: bought.license.originOrderId } }), 1, 'no new license for a renewal');

    // replays do not extend twice
    await t.http.post(`/api/gateways/transactions/${paid.transactionId}/confirm`).set(admin.auth).send({}).expect(200);
    await t.app.get(DomainEvents).emit('invoice.paid', { organizationId: platformId, invoiceId: order.invoiceId!, paymentId: paid.confirm.paymentId });
    const final = await t.prisma.license.findUniqueOrThrow({ where: { id: lic.id } });
    assert.equal(final.updatesUntil.getTime(), after.updatesUntil.getTime());
    assert.equal(final.supportUntil.getTime(), after.supportUntil.getTime());
  });
});

describe('managed hybrid provisioning', () => {
  let subId: string;
  let orderId: string;
  let buyer: Buyer;

  it('creates a subscription, a recurring hosting invoice and an implementation project', async () => {
    buyer = await registerBuyer('hybrid');
    const input = { planKey: 'managed-business', interval: 'MONTHLY', userCount: 30, addons: { 'brand-customization': 1, 'data-migration': 1 } } as const;
    const est = estimate({ planKey: input.planKey, interval: input.interval, userCount: input.userCount, addons: input.addons });
    const co = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email, { ...input, domain: 'erp.hybrid-buyer.example' })).expect(201);
    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: co.body.orderNumber } });
    orderId = order.id;
    assert.equal(order.model, 'MANAGED_HYBRID');
    assert.equal(order.billingInterval, 'MONTHLY');
    // Managed hosting is billed in advance: the first invoice carries the one-time items AND the first hosting period.
    assert.equal(order.total.toFixed(2), (est.dueNowCents / 100).toFixed(2), 'the order invoice is what the estimator calls "due up front"');
    assert.equal(est.oneTimeCents, 114_000);
    assert.equal(order.total.toFixed(2), '1318.80', '1140.00 setup and one-time items + 149.00 hosting + 29.80 for one started block of extra users');
    const invoiced = await t.prisma.invoice.findFirstOrThrow({ where: { id: order.invoiceId! }, include: { lines: true } });
    assert.ok(invoiced.lines.some((l) => /managed hosting \(monthly\)/.test(l.description)), 'the hosting period is a line of the first invoice');
    assert.ok(invoiced.lines.some((l) => /Additional users/.test(l.description)), 'and so are the extra users');

    await payAndConfirm(co.body.payToken);

    const sub = await t.prisma.hostingSubscription.findFirstOrThrow({ where: { orderId }, include: { recurringInvoice: { include: { lines: true } } } });
    subId = sub.id;
    assert.match(sub.number, /^HST-\d+$/);
    assert.equal(sub.status, 'PROVISIONING');
    assert.equal(sub.billingInterval, 'MONTHLY');
    assert.equal(sub.amount.toFixed(2), (est.recurringCents / 100).toFixed(2));
    assert.equal(sub.amount.toFixed(2), '178.80', '149.00 + one started block of 25 extra users (29.80)');
    assert.equal(sub.customDomain, 'erp.hybrid-buyer.example');

    const rec = sub.recurringInvoice!;
    assert.equal(rec.status, 'ACTIVE');
    assert.equal(rec.frequency, 'MONTHLY');
    assert.equal(rec.contactId, order.contactId);
    assert.equal(iso(rec.nextRunDate), iso(nextRun(todayUtc(), 'MONTHLY', 1)), 'first hosting invoice one period after today');
    assert.equal(rec.lines.reduce((s, l) => s + Number(l.unitPrice) * Number(l.quantity), 0).toFixed(2), '178.80');
    assert.equal(iso(sub.currentPeriodEnd), iso(rec.nextRunDate));

    const updated = await t.prisma.licenseOrder.findUniqueOrThrow({ where: { id: orderId }, include: { project: true } });
    assert.equal(updated.status, 'PROVISIONING');
    assert.ok(updated.provisionedAt);
    assert.match(updated.project!.code, /^IMPL-\d+$/);
    assert.equal(updated.project!.contactId, order.contactId);
    assert.equal(await t.prisma.license.count({ where: { originOrderId: orderId } }), 0, 'hybrid orders have no license');
  });

  it('is idempotent: replays create one subscription, one recurring invoice, one project', async () => {
    const order = await t.prisma.licenseOrder.findUniqueOrThrow({ where: { id: orderId } });
    const events = t.app.get(DomainEvents);
    await events.emit('invoice.paid', { organizationId: platformId, invoiceId: order.invoiceId!, paymentId: 'replay' });
    await Promise.all([1, 2].map(() => t.app.get(ProvisioningService).provision(platformId, orderId)));
    assert.equal(await t.prisma.hostingSubscription.count({ where: { orderId } }), 1);
    assert.equal(await t.prisma.recurringInvoice.count({ where: { organizationId: platformId, name: { contains: (await t.prisma.hostingSubscription.findUniqueOrThrow({ where: { id: subId } })).number } } }), 1);
    assert.equal(await t.prisma.project.count({ where: { organizationId: platformId, contact: { email: buyer.email } } }), 1);
  });

  it('the customer sees the subscription; staff bring the instance online which activates it', async () => {
    let hub = await t.http.get('/api/client-hub/hosting').set(buyer.session.auth).expect(200);
    assert.equal(hub.body.items.length, 1);
    assert.equal(hub.body.items[0].status, 'PROVISIONING');
    assert.equal(hub.body.items[0].instance, null);

    await t.http.post(`/api/licensing/hosting/${subId}/instance`).set(admin.auth).send({ name: 'hybrid-buyer-prod', domain: 'erp.hybrid-buyer.example', region: 'ap-southeast-1', status: 'ONLINE', cpuPercent: 12.5, uptimePercent30d: '99.95' }).expect(201);
    await t.http.post(`/api/licensing/hosting/${subId}/instance`).set(admin.auth).send({ name: 'second' }).expect(409);
    await t.http.post(`/api/licensing/hosting/${subId}/instance/backups`).set(admin.auth).send({ status: 'SUCCESS', sizeBytes: 123_456_789 }).expect(201);
    await t.http.post(`/api/licensing/hosting/${subId}/instance/backups`).set(admin.auth).send({ status: 'FAILED', error: 'disk full' }).expect(201);

    const sub = await t.prisma.hostingSubscription.findUniqueOrThrow({ where: { id: subId } });
    assert.equal(sub.status, 'ACTIVE', 'first ONLINE moves the subscription out of PROVISIONING');
    assert.equal((await t.prisma.licenseOrder.findUniqueOrThrow({ where: { id: orderId } })).status, 'ACTIVE');

    hub = await t.http.get('/api/client-hub/hosting').set(buyer.session.auth).expect(200);
    const item = hub.body.items[0];
    assert.equal(item.status, 'ACTIVE');
    assert.equal(item.instance.status, 'ONLINE');
    assert.equal(item.instance.backups.length, 2);
    assert.equal(item.instance.backups.find((b: { status: string }) => b.status === 'SUCCESS').sizeBytes, 123_456_789);
    assert.ok(!('notes' in item.instance) && !('ipAddress' in item.instance), 'internal fields are not exposed to customers');

    const changes = await t.prisma.webhookDelivery.findMany({ where: { endpointId: webhookEndpointId, event: 'hosting.status_changed', payload: { path: ['data', 'subscriptionId'], equals: subId } } });
    assert.ok(changes.length >= 2, 'instance and subscription status changes emit hosting.status_changed');
  });

  it('status changes emit hosting.status_changed and cancelling stops the recurring billing', async () => {
    await t.http.patch(`/api/licensing/hosting/${subId}/instance`).set(admin.auth).send({ status: 'DEGRADED' }).expect(200);
    await t.http.patch(`/api/licensing/hosting/${subId}`).set(admin.auth).send({ status: 'PAST_DUE' }).expect(200);
    const cancelled = await t.http.patch(`/api/licensing/hosting/${subId}`).set(admin.auth).send({ status: 'CANCELLED' }).expect(200);
    assert.equal(cancelled.body.status, 'CANCELLED');
    assert.ok(cancelled.body.cancelledAt);
    assert.equal(cancelled.body.recurringInvoice.status, 'CANCELLED');
    const events = await t.prisma.webhookDelivery.findMany({ where: { endpointId: webhookEndpointId, event: 'hosting.status_changed', payload: { path: ['data', 'subscriptionId'], equals: subId } } });
    const transitions = events.map((e) => (e.payload as { data: { scope: string; from: string; to: string } }).data).map((d) => `${d.scope}:${d.from}>${d.to}`);
    for (const x of ['instance:PROVISIONING>ONLINE', 'subscription:PROVISIONING>ACTIVE', 'instance:ONLINE>DEGRADED', 'subscription:ACTIVE>PAST_DUE', 'subscription:PAST_DUE>CANCELLED']) assert.ok(transitions.includes(x), x);
  });
});

// ================================================================== client hub rules

describe('guest checkout, then registration with the same e-mail', () => {
  const sha = (raw: string) => createHash('sha256').update(raw).digest('hex');
  /** The raw token is only in the e-mail, so the test stores one it knows (same shape the service stores). */
  async function confirmationToken(userId: string) {
    const raw = `link-${uid()}-${uid()}-${uid()}`;
    await t.prisma.authToken.create({ data: { userId, purpose: 'EMAIL_VERIFY', tokenHash: sha(raw), expiresAt: new Date(Date.now() + 3_600_000) } });
    return raw;
  }

  it('does not expose the guest order until the mailbox owner confirms, then links it', async () => {
    const email = `guest-${uid()}@example.test`;
    const order = await t.http.post('/api/public/orders').send(checkoutBody(email)).expect(201);
    await payAndConfirm(order.body.payToken);
    const license = await t.prisma.license.findFirstOrThrow({ where: { originOrder: { number: order.body.orderNumber } } });

    const password = `Zq7!${uid()}Lm4x`;
    await t.http.post('/api/auth/register').send({ name: 'Late Registrant', company: `Late ${uid()} Lda`, email, password, locale: 'en' }).expect(201);
    const session = await login(t, email, password);

    // Registering with the address is not enough: the license stays hidden, and a confirmation e-mail was queued.
    const before = await t.http.get('/api/client-hub/licenses').set(session.auth).expect(200);
    assert.equal(before.body.meta.total, 0, 'an unverified registration must not see the license of the buyer');
    assert.equal(await t.prisma.authToken.count({ where: { userId: session.userId, purpose: 'EMAIL_VERIFY', usedAt: null } }), 1);
    const mail = await t.prisma.emailLog.findFirstOrThrow({ where: { toEmail: email, subject: { contains: 'Confirm your e-mail' } } });
    assert.equal(mail.entityId, session.userId);

    // Another customer, even with a valid confirmation of their own, links nothing of this buyer.
    const other = await registerBuyer();
    const otherToken = await confirmationToken(other.session.userId);
    assert.equal((await t.http.post('/api/auth/link-contacts').send({ token: otherToken }).expect(200)).body.linked, 0);
    assert.equal((await t.http.get('/api/client-hub/licenses').set(other.session.auth).expect(200)).body.meta.total, 0);

    await t.http.post('/api/auth/link-contacts').send({ token: 'not-a-real-token-not-a-real-token' }).expect(400);

    // "Send it again" invalidates the earlier link and queues a new one.
    await t.http.post('/api/auth/link-contacts/request').set(session.auth).expect(202);
    assert.equal(await t.prisma.authToken.count({ where: { userId: session.userId, purpose: 'EMAIL_VERIFY', usedAt: null, expiresAt: { gt: new Date() } } }), 1);
    await t.http.post('/api/auth/link-contacts/request').expect(401); // needs a signed-in customer

    const raw = await confirmationToken(session.userId);
    const linked = await t.http.post('/api/auth/link-contacts').send({ token: raw }).expect(200);
    assert.equal(linked.body.linked, 1);
    const after = await t.http.get('/api/client-hub/licenses').set(session.auth).expect(200);
    assert.equal(after.body.meta.total, 1);
    assert.equal(after.body.items[0].key, license.key);
    assert.equal((await t.prisma.user.findUniqueOrThrow({ where: { id: session.userId } })).emailVerifiedAt !== null, true);

    // single use, and nothing is left to link
    assert.equal((await t.http.post('/api/auth/link-contacts').send({ token: raw }).expect(400)).body.code, 'INVALID_TOKEN');
    const queued = await t.prisma.authToken.count({ where: { userId: session.userId, purpose: 'EMAIL_VERIFY' } });
    await t.http.post('/api/auth/link-contacts/request').set(session.auth).expect(202);
    assert.equal(await t.prisma.authToken.count({ where: { userId: session.userId, purpose: 'EMAIL_VERIFY' } }), queued, 'no new e-mail when nothing is unlinked');
  });

  it('registering first and buying afterwards needs no confirmation', async () => {
    const bought = await buyPerpetual();
    const list = await t.http.get('/api/client-hub/licenses').set(bought.buyer.session.auth).expect(200);
    assert.equal(list.body.meta.total, 1);
    assert.equal(await t.prisma.authToken.count({ where: { userId: bought.buyer.session.userId, purpose: 'EMAIL_VERIFY' } }), 0);
  });
});

describe('client hub: domain binding', () => {
  let b: Bought; // plan max 1 + 1 extra = 2 installations

  before(async () => {
    b = await buyPerpetual({ addons: { 'extra-installation': 1 } });
  });

  it('normalizes hostnames and rejects invalid ones', () => {
    assert.equal(normalizeDomain('HTTPS://User:pw@App.Example.COM:8443/path?q=1#x'), 'app.example.com');
    assert.equal(normalizeDomain('erp.company.tl.'), 'erp.company.tl');
    assert.equal(normalizeDomain('localhost:3000'), 'localhost');
    assert.equal(normalizeDomain('xn--bcher-kva.example'), 'xn--bcher-kva.example');
    for (const bad of ['', ' ', 'no spaces.com', 'a_b.example.com', '-a.example.com', 'a-.example.com', 'example', '10.0.0.1', '[::1]', 'http://', 'exa mple.com', 'ex..ample.com', `${'a'.repeat(64)}.com`, 'example.c']) assert.equal(normalizeDomain(bad), null, bad);
  });

  it('binds domains up to maxInstallations, rejects duplicates, and frees slots on deactivation', async () => {
    const auth = b.buyer.session.auth;
    const url = `/api/client-hub/licenses/${b.license.id}/activations`;
    const one = await t.http.post(url).set(auth).send({ domain: 'HTTPS://App.Buyer-One.example:8443/login' }).expect(201);
    assert.equal(one.body.domain, 'app.buyer-one.example');
    assert.equal(one.body.status, 'ACTIVE');
    assert.equal((await t.http.post(url).set(auth).send({ domain: 'app.buyer-one.example' }).expect(409)).body.code, 'DOMAIN_ALREADY_ACTIVE');
    assert.equal((await t.http.post(url).set(auth).send({ domain: 'not a domain' }).expect(400)).body.code, 'INVALID_DOMAIN');
    const two = await t.http.post(url).set(auth).send({ domain: 'second.buyer.example' }).expect(201);
    assert.equal((await t.http.post(url).set(auth).send({ domain: 'third.buyer.example' }).expect(409)).body.code, 'ACTIVATION_LIMIT_REACHED');

    // staging / development bindings do not consume a production slot
    await t.http.post(url).set(auth).send({ domain: 'staging.buyer.example', environment: 'STAGING' }).expect(201);

    // concurrent activations never exceed the limit
    const del = await t.http.delete(`${url}/${one.body.id}`).set(auth).expect(200);
    assert.equal(del.body.status, 'DEACTIVATED');
    assert.ok(del.body.deactivatedAt);
    await t.http.delete(`${url}/${one.body.id}`).set(auth).expect(200); // idempotent
    const race = await Promise.all(['r1.buyer.example', 'r2.buyer.example', 'r3.buyer.example'].map((domain) => t.http.post(url).set(auth).send({ domain })));
    assert.equal(race.filter((r) => r.status === 201).length, 1, 'only one free slot');
    assert.equal(race.filter((r) => r.status === 409).length, 2);
    assert.equal(await t.prisma.licenseActivation.count({ where: { licenseId: b.license.id, status: 'ACTIVE', environment: 'PRODUCTION' } }), 2);

    // a deactivated domain can come back once a slot is free
    await t.http.delete(`${url}/${two.body.id}`).set(auth).expect(200);
    const back = await t.http.post(url).set(auth).send({ domain: 'app.buyer-one.example' }).expect(201);
    assert.equal(back.body.id, one.body.id, 'the same row is reused (unique per license+domain)');

    const detail = await t.http.get(`/api/client-hub/licenses/${b.license.id}`).set(auth).expect(200);
    assert.equal(detail.body.activeInstallations, 2);
    assert.equal(detail.body.orderNumber, b.order.orderNumber);
    assert.ok(detail.body.activations.some((a: { status: string }) => a.status === 'DEACTIVATED'));
    assert.ok(detail.body.signature);
  });

  it('only ACTIVE licenses can bind domains', async () => {
    const fresh = await buyPerpetual();
    await t.http.post(`/api/licensing/licenses/${fresh.license.id}/suspend`).set(admin.auth).send({ reason: 'chargeback review' }).expect(200);
    const res = await t.http.post(`/api/client-hub/licenses/${fresh.license.id}/activations`).set(fresh.buyer.session.auth).send({ domain: 'x.example.com' }).expect(409);
    assert.equal(res.body.code, 'LICENSE_NOT_ACTIVE');
  });

  it('overview summarizes the customer account', async () => {
    const res = await t.http.get('/api/client-hub/overview').set(b.buyer.session.auth).expect(200);
    assert.equal(res.body.licenses.total, 1);
    assert.equal(res.body.licenses.active, 1);
    assert.equal(res.body.activations.active, 3, '2 production + 1 staging');
    assert.equal(res.body.invoices.unpaidCount, 0);
    assert.equal(res.body.contacts.length, 1);
  });
});

describe('client hub: releases and downloads', () => {
  let b: Bought;
  let releaseId: string;
  let artifactId: string;
  const content = Buffer.from(`670biz release payload ${uid()}\n`.repeat(50));
  const sha = createHash('sha256').update(content).digest('hex');
  const version = `7.${Date.now() % 1_000_000}.${Math.floor(Math.random() * 1000)}`;
  const storageKey = `${version}/670biz-${version}-source.zip`;

  before(async () => {
    b = await buyPerpetual();
    await mkdir(join(RELEASES_ROOT, version), { recursive: true });
    await writeFile(join(RELEASES_ROOT, storageKey), content);
  });

  it('staff create a release, register artifacts (metadata only) and publish', async () => {
    assert.equal((await t.http.post('/api/licensing/releases').set(hubClient.auth).send({ version }).expect(403)).body.code, 'MISSING_PERMISSION');
    const rel = await t.http.post('/api/licensing/releases').set(admin.auth).send({ version, title: 'Test release', releaseNotes: '# notes', requirements: { node: '>=22' } }).expect(201);
    releaseId = rel.body.id;
    assert.equal(rel.body.isPublished, false);
    assert.equal((await t.http.post('/api/licensing/releases').set(admin.auth).send({ version }).expect(409)).body.code, 'RELEASE_VERSION_TAKEN');
    await t.http.post('/api/licensing/releases').set(admin.auth).send({ version: 'banana' }).expect(400);
    assert.equal((await t.http.post(`/api/licensing/releases/${releaseId}/publish`).set(admin.auth).send({}).expect(409)).body.code, 'RELEASE_EMPTY');

    // unsafe storage keys are refused at registration
    for (const key of ['../escape.zip', '/etc/passwd', 'a/../../b.zip', 'C:\\x.zip', 'a\\b.zip']) {
      await t.http.post(`/api/licensing/releases/${releaseId}/artifacts`).set(admin.auth).send({ kind: 'SOURCE_ARCHIVE', filename: 'x.zip', storageKey: key, sizeBytes: 1, sha256: sha }).expect(400);
    }
    await t.http.post(`/api/licensing/releases/${releaseId}/artifacts`).set(admin.auth).send({ kind: 'SOURCE_ARCHIVE', filename: 'x.zip', storageKey, sizeBytes: 1, sha256: 'xyz' }).expect(400);
    const art = await t.http.post(`/api/licensing/releases/${releaseId}/artifacts`).set(admin.auth).send({ kind: 'SOURCE_ARCHIVE', filename: `670biz-${version}-source.zip`, storageKey, sizeBytes: content.length, sha256: sha }).expect(201);
    artifactId = art.body.id;
    assert.equal(art.body.sizeBytes, content.length);

    // not downloadable / not listed before publishing
    const list = await t.http.get('/api/client-hub/releases').set(b.buyer.session.auth).expect(200);
    assert.ok(!list.body.items.some((r: { id: string }) => r.id === releaseId));
    await t.http.get(`/api/client-hub/releases/${releaseId}/artifacts/${artifactId}/download`).set(b.buyer.session.auth).expect(404);

    const pub = await t.http.post(`/api/licensing/releases/${releaseId}/publish`).set(admin.auth).send({}).expect(200);
    assert.equal(pub.body.isPublished, true);
    assert.ok(pub.body.publishedAt);
    assert.equal((await t.http.delete(`/api/licensing/releases/${releaseId}`).set(admin.auth).expect(409)).body.code, 'RELEASE_IN_USE');
  });

  it('an entitled customer lists the release as downloadable and downloads it with checksum, audit row and counter', async () => {
    const auth = b.buyer.session.auth;
    const list = await t.http.get('/api/client-hub/releases').set(auth).expect(200);
    const rel = list.body.items.find((r: { id: string }) => r.id === releaseId);
    assert.ok(rel);
    assert.equal(rel.downloadable, true);
    assert.equal(rel.artifacts[0].sha256, sha);
    assert.ok(new Date(list.body.updatesUntil) > new Date());

    const res = await t.http.get(`/api/client-hub/releases/${releaseId}/artifacts/${artifactId}/download`).set(auth).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    assert.ok((res.body as Buffer).equals(content), 'the file bytes are streamed intact');
    assert.equal(res.headers['x-checksum-sha256'], sha);
    assert.match(res.headers['content-disposition'] ?? '', /attachment; filename="670biz-/);
    assert.equal(res.headers['content-length'], String(content.length));

    assert.equal(await t.prisma.releaseDownload.count({ where: { licenseId: b.license.id, artifactId } }), 1);
    const row = await t.prisma.releaseDownload.findFirstOrThrow({ where: { licenseId: b.license.id, artifactId } });
    assert.equal(row.userId, b.buyer.session.userId);
    assert.equal((await t.prisma.releaseArtifact.findUniqueOrThrow({ where: { id: artifactId } })).downloadCount, 1);
  });

  it('is blocked when the release was published after updatesUntil, allowed again after a renewal window', async () => {
    const auth = b.buyer.session.auth;
    const lic = await t.prisma.license.findUniqueOrThrow({ where: { id: b.license.id } });
    // updates ended yesterday; the release was published today
    await t.prisma.license.update({ where: { id: lic.id }, data: { updatesUntil: new Date(Date.now() - DAY) } });
    const list = await t.http.get('/api/client-hub/releases').set(auth).expect(200);
    assert.equal(list.body.items.find((r: { id: string }) => r.id === releaseId).downloadable, false);
    const denied = await t.http.get(`/api/client-hub/releases/${releaseId}/artifacts/${artifactId}/download`).set(auth).expect(403);
    assert.equal(denied.body.code, 'UPDATES_EXPIRED');
    assert.equal((await t.prisma.releaseArtifact.findUniqueOrThrow({ where: { id: artifactId } })).downloadCount, 1, 'denied attempts are not counted');

    // an older release (published before updatesUntil) is still downloadable
    await t.prisma.release.update({ where: { id: releaseId }, data: { publishedAt: new Date(Date.now() - 5 * DAY) } });
    await t.http.get(`/api/client-hub/releases/${releaseId}/artifacts/${artifactId}/download`).set(auth).expect(200);

    // revoked licenses cannot download at all
    await t.prisma.license.update({ where: { id: lic.id }, data: { updatesUntil: lic.updatesUntil } });
    await t.http.post(`/api/licensing/licenses/${lic.id}/revoke`).set(admin.auth).send({ reason: 'fraud' }).expect(200);
    const revoked = await t.http.get(`/api/client-hub/releases/${releaseId}/artifacts/${artifactId}/download`).set(auth).expect(403);
    assert.equal(revoked.body.code, 'NO_ACTIVE_LICENSE');
  });

  it('rejects path traversal in a storage key and never reads outside RELEASES_PATH', async () => {
    const fresh = await buyPerpetual();
    const secretName = `secret-${uid()}.txt`;
    const outside = join(dirname(RELEASES_ROOT), secretName);
    await writeFile(outside, 'TOP SECRET');
    try {
      const rel = await t.prisma.release.create({ data: { organizationId: platformId, version: `8.${Date.now() % 1_000_000}.${Math.floor(Math.random() * 1000)}`, isPublished: true, publishedAt: new Date(Date.now() - DAY) } });
      const evil = await t.prisma.releaseArtifact.create({ data: { releaseId: rel.id, kind: 'SOURCE_ARCHIVE', filename: 'evil.zip', storageKey: `../${secretName}`, sizeBytes: BigInt(10), sha256: sha } });
      const abs = await t.prisma.releaseArtifact.create({ data: { releaseId: rel.id, kind: 'SOURCE_ARCHIVE', filename: 'abs.zip', storageKey: outside, sizeBytes: BigInt(10), sha256: sha } });
      const missing = await t.prisma.releaseArtifact.create({ data: { releaseId: rel.id, kind: 'SOURCE_ARCHIVE', filename: 'gone.zip', storageKey: 'does/not/exist.zip', sizeBytes: BigInt(10), sha256: sha } });
      for (const a of [evil, abs]) {
        const res = await t.http.get(`/api/client-hub/releases/${rel.id}/artifacts/${a.id}/download`).set(fresh.buyer.session.auth).expect(400);
        assert.equal(res.body.code, 'INVALID_STORAGE_PATH');
        assert.ok(!JSON.stringify(res.body).includes('SECRET'));
      }
      await t.http.get(`/api/client-hub/releases/${rel.id}/artifacts/${missing.id}/download`).set(fresh.buyer.session.auth).expect(404);
      assert.equal(await t.prisma.releaseDownload.count({ where: { releaseId: rel.id } }), 0, 'failed downloads leave no audit row');
    } finally {
      await rm(outside, { force: true });
    }
  });
});

// ================================================================== public license check-in

describe('license check-in', () => {
  const check = (body: Record<string, unknown>) => t.http.post('/api/public/licenses/check').send(body);

  it('accepts a valid license, auto-activates the domain, records version and check-in time', async () => {
    const b = await buyPerpetual({ addons: { 'extra-installation': 1 } });
    const res = await check({ key: b.license.key, domain: 'https://App.CheckIn.example/', installationId: 'inst-1', version: '1.2.3' }).expect(200);
    assert.equal(res.body.valid, true);
    assert.equal(res.body.status, 'ACTIVE');
    assert.equal(res.body.maxInstallations, 2);
    assert.equal(res.body.whiteLabel, true);
    assert.equal(res.body.signature, b.license.signature);
    assert.equal(res.body.supportActive, true);
    assert.equal(res.body.updatesUntil, b.license.updatesUntil.toISOString());
    assert.equal(res.body.supportUntil, b.license.supportUntil.toISOString());

    const act = await t.prisma.licenseActivation.findFirstOrThrow({ where: { licenseId: b.license.id, domain: 'app.checkin.example' } });
    assert.equal(act.status, 'ACTIVE');
    assert.equal(act.appVersion, '1.2.3');
    assert.equal(act.installationId, 'inst-1');
    assert.ok(act.lastCheckInAt);
    assert.ok((await t.prisma.license.findUniqueOrThrow({ where: { id: b.license.id } })).lastCheckInAt);

    // a second check from the same domain is accepted and does not consume another slot; key case is forgiven
    await check({ key: b.license.key.toLowerCase(), domain: 'app.checkin.example', installationId: 'inst-1', version: '1.2.4' }).expect(200).then((r) => assert.equal(r.body.valid, true));
    assert.equal(await t.prisma.licenseActivation.count({ where: { licenseId: b.license.id } }), 1);
    assert.equal((await t.prisma.licenseActivation.findUniqueOrThrow({ where: { id: act.id } })).appVersion, '1.2.4');
    // a second domain uses the second slot; a third is refused
    assert.equal((await check({ key: b.license.key, domain: 'two.checkin.example' }).expect(200)).body.valid, true);
    assert.deepEqual((await check({ key: b.license.key, domain: 'three.checkin.example' }).expect(200)).body, GENERIC_INVALID);
  });

  it('every failure looks identical: unknown key, bad domain, tampered signature, tampered limits, no slot', async () => {
    const b = await buyPerpetual();
    const bodyOf = async (body: Record<string, unknown>) => (await check(body).expect(200)).body;

    assert.deepEqual(await bodyOf({ key: '670B-AAAA-BBBB-CCCC-DDDD', domain: 'a.example.com' }), GENERIC_INVALID);
    assert.deepEqual(await bodyOf({ key: b.license.key, domain: 'not a domain' }), GENERIC_INVALID);
    await check({ key: b.license.key }).expect(400);

    // forged signature
    await t.prisma.license.update({ where: { id: b.license.id }, data: { signature: 'f'.repeat(64) } });
    assert.deepEqual(await bodyOf({ key: b.license.key, domain: 'a.example.com' }), GENERIC_INVALID);
    await t.prisma.license.update({ where: { id: b.license.id }, data: { signature: b.license.signature } });
    assert.equal((await bodyOf({ key: b.license.key, domain: 'a.example.com' })).valid, true);

    // the limit is part of the signed payload: bumping it in the database without re-signing breaks the license
    await t.prisma.license.update({ where: { id: b.license.id }, data: { maxInstallations: 50 } });
    assert.deepEqual(await bodyOf({ key: b.license.key, domain: 'b.example.com' }), GENERIC_INVALID);
    await t.prisma.license.update({ where: { id: b.license.id }, data: { maxInstallations: 1 } });

    // the single slot is taken by a.example.com
    assert.deepEqual(await bodyOf({ key: b.license.key, domain: 'b.example.com' }), GENERIC_INVALID);
    assert.equal((await bodyOf({ key: b.license.key, domain: 'a.example.com' })).valid, true);
  });

  it('expired updates/support do not stop a perpetual license from running', async () => {
    const b = await buyPerpetual();
    const gone = new Date(Date.now() - 400 * DAY);
    await t.prisma.license.update({ where: { id: b.license.id }, data: { updatesUntil: gone, supportUntil: gone } });
    const res = await check({ key: b.license.key, domain: 'old.example.com' }).expect(200);
    assert.equal(res.body.valid, true);
    assert.equal(res.body.supportActive, false);
    assert.equal(res.body.updatesActive, false);
    assert.equal(res.body.updatesUntil, gone.toISOString());
  });

  it('revoked and suspended licenses fail; reactivation restores a suspended one; revocation is final', async () => {
    const b = await buyPerpetual();
    const body = { key: b.license.key, domain: 'rv.example.com' };
    assert.equal((await check(body).expect(200)).body.valid, true);

    await t.http.post(`/api/licensing/licenses/${b.license.id}/suspend`).set(admin.auth).send({ reason: 'payment dispute' }).expect(200);
    assert.deepEqual((await check(body).expect(200)).body, GENERIC_INVALID);
    const re = await t.http.post(`/api/licensing/licenses/${b.license.id}/reactivate`).set(admin.auth).send({}).expect(200);
    assert.equal(re.body.status, 'ACTIVE');
    assert.equal((await check(body).expect(200)).body.valid, true);

    const rev = await t.http.post(`/api/licensing/licenses/${b.license.id}/revoke`).set(admin.auth).send({ reason: 'license abuse' }).expect(200);
    assert.equal(rev.body.status, 'REVOKED');
    assert.ok(rev.body.revokedAt);
    assert.deepEqual((await check(body).expect(200)).body, GENERIC_INVALID);
    assert.equal((await t.http.post(`/api/licensing/licenses/${b.license.id}/reactivate`).set(admin.auth).send({}).expect(409)).body.code, 'LICENSE_REVOKED');
    await t.http.post(`/api/licensing/licenses/${b.license.id}/revoke`).set(admin.auth).send({}).expect(400); // reason required

    const hooks = await t.prisma.webhookDelivery.findMany({ where: { endpointId: webhookEndpointId, event: 'license.revoked', payload: { path: ['data', 'licenseId'], equals: b.license.id } } });
    assert.deepEqual(hooks.map((h) => (h.payload as { data: { status: string } }).data.status).sort(), ['REVOKED', 'SUSPENDED']);
  });

  it('changing the installation limit through the API re-signs the license', async () => {
    const b = await buyPerpetual();
    await check({ key: b.license.key, domain: 'one.example.com' }).expect(200);
    assert.deepEqual((await check({ key: b.license.key, domain: 'two.example.com' }).expect(200)).body, GENERIC_INVALID);
    const patched = await t.http.patch(`/api/licensing/licenses/${b.license.id}`).set(admin.auth).send({ maxInstallations: 3, notes: 'goodwill' }).expect(200);
    assert.equal(patched.body.maxInstallations, 3);
    assert.notEqual(patched.body.signature, b.license.signature);
    assert.equal(patched.body.signature, crypto.licenseSignature([b.license.key, b.license.contactId, 'perpetual-standard', b.license.issuedAt.toISOString(), 3]));
    const ok = await check({ key: b.license.key, domain: 'two.example.com' }).expect(200);
    assert.equal(ok.body.valid, true);
    assert.equal(ok.body.maxInstallations, 3);
    assert.equal((await t.http.patch(`/api/licensing/licenses/${b.license.id}`).set(admin.auth).send({ maxInstallations: 1 }).expect(409)).body.code, 'ACTIVATIONS_EXCEED_LIMIT');
  });

  it('the seeded sample license verifies', async () => {
    const seeded = await t.prisma.license.findFirst({ where: { organizationId: platformId, contact: { email: DEMO.hubClient } } });
    if (!seeded) return;
    const res = await check({ key: seeded.key, domain: 'erp.sample-customer.example', installationId: 'seed', version: '0.1.0' }).expect(200);
    assert.equal(res.body.valid, true, 'seed signs with the same LICENSE_SIGNING_SECRET and payload layout');
  });
});

// ================================================================== tenant isolation

describe('client hub: tenant isolation between customers', () => {
  let hubLicense: { id: string; key: string; contactId: string };
  let hybridSub: { id: string; contactId: string };
  let hubActivation: { id: string } | null;

  before(async () => {
    const hubContactIds = (await t.prisma.portalAccess.findMany({ where: { userId: hubClient.userId } })).map((p) => p.contactId);
    const hybridContactIds = (await t.prisma.portalAccess.findMany({ where: { userId: hybridClient.userId } })).map((p) => p.contactId);
    assert.ok(hubContactIds.length && hybridContactIds.length && !hubContactIds.some((c) => hybridContactIds.includes(c)), 'the two seeded customers are different contacts');
    hubLicense = await t.prisma.license.findFirstOrThrow({ where: { contactId: { in: hubContactIds } } });
    hybridSub = await t.prisma.hostingSubscription.findFirstOrThrow({ where: { contactId: { in: hybridContactIds } } });
    hubActivation = await t.prisma.licenseActivation.findFirst({ where: { licenseId: hubLicense.id } });
  });

  it('each customer lists only their own licenses, hosting and invoices', async () => {
    const hubLicenses = await t.http.get('/api/client-hub/licenses').set(hubClient.auth).expect(200);
    assert.ok(hubLicenses.body.items.length >= 1);
    const ids = hubLicenses.body.items.map((l: { id: string }) => l.id);
    assert.ok(ids.includes(hubLicense.id));
    for (const id of ids) assert.equal((await t.prisma.license.findUniqueOrThrow({ where: { id } })).contactId, hubLicense.contactId);

    const hybridLicenses = await t.http.get('/api/client-hub/licenses').set(hybridClient.auth).expect(200);
    assert.equal(hybridLicenses.body.meta.total, 0);
    assert.deepEqual(hybridLicenses.body.items, []);

    const hubHosting = await t.http.get('/api/client-hub/hosting').set(hubClient.auth).expect(200);
    assert.deepEqual(hubHosting.body.items, [], 'the perpetual customer has no hosting');
    const hybridHosting = await t.http.get('/api/client-hub/hosting').set(hybridClient.auth).expect(200);
    assert.ok(hybridHosting.body.items.some((s: { id: string }) => s.id === hybridSub.id));

    for (const [session, owner] of [[hubClient, hubLicense.contactId], [hybridClient, hybridSub.contactId]] as const) {
      const inv = await t.http.get('/api/client-hub/invoices?pageSize=100').set(session.auth).expect(200);
      assert.ok(inv.body.items.length >= 1);
      for (const i of inv.body.items) assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: i.id } })).contactId, owner);
    }
  });

  it("another customer's license, activations, renewal and downloads are 404, not 403", async () => {
    const h = hybridClient.auth;
    // Compare against the state at the start (the seeded data may legitimately have been changed by earlier manual testing).
    const statusBefore = hubActivation ? (await t.prisma.licenseActivation.findUniqueOrThrow({ where: { id: hubActivation.id } })).status : null;
    await t.http.get(`/api/client-hub/licenses/${hubLicense.id}`).set(h).expect(404);
    await t.http.post(`/api/client-hub/licenses/${hubLicense.id}/activations`).set(h).send({ domain: 'steal.example.com' }).expect(404);
    if (hubActivation) await t.http.delete(`/api/client-hub/licenses/${hubLicense.id}/activations/${hubActivation.id}`).set(h).expect(404);
    await t.http.post(`/api/client-hub/licenses/${hubLicense.id}/renew`).set(h).expect(404);
    await t.http.get(`/api/client-hub/releases?licenseId=${hubLicense.id}`).set(h).expect(404);
    // hubclient's activation is untouched by the other customer's attempts
    if (hubActivation) assert.equal((await t.prisma.licenseActivation.findUniqueOrThrow({ where: { id: hubActivation.id } })).status, statusBefore);

    // the customer cannot reach a different customer's activation through their own license either
    const mine = await buyPerpetual();
    const theirs = await t.prisma.licenseActivation.findFirst({ where: { licenseId: hubLicense.id } });
    if (theirs) await t.http.delete(`/api/client-hub/licenses/${mine.license.id}/activations/${theirs.id}`).set(mine.buyer.session.auth).expect(404);
  });

  it("another customer's invoice and download entitlement are not reachable", async () => {
    const hybridInvoice = await t.prisma.invoice.findFirstOrThrow({ where: { contactId: hybridSub.contactId, status: { not: 'DRAFT' } } });
    await t.http.get(`/api/client-hub/invoices/${hybridInvoice.id}`).set(hubClient.auth).expect(404);
    const own = await t.http.get(`/api/client-hub/invoices/${hybridInvoice.id}`).set(hybridClient.auth).expect(200);
    assert.equal(own.body.number, hybridInvoice.number);

    const rel = await t.prisma.release.findFirst({ where: { organizationId: platformId, isPublished: true, artifacts: { some: {} } }, include: { artifacts: true } });
    assert.ok(rel, 'there is a published release');
    const art = rel.artifacts[0]!;
    // a customer without any license is not entitled, whatever the release
    const denied = await t.http.get(`/api/client-hub/releases/${rel.id}/artifacts/${art.id}/download`).set(hybridClient.auth).expect(403);
    assert.equal(denied.body.code, 'NO_ACTIVE_LICENSE');
    // borrowing someone else's license id does not help
    await t.http.get(`/api/client-hub/releases/${rel.id}/artifacts/${art.id}/download?licenseId=${hubLicense.id}`).set(hybridClient.auth).expect(404);
  });

  it('tickets are scoped to the customer and can only link their own license / hosting', async () => {
    const mine = await t.http.post('/api/client-hub/tickets').set(hubClient.auth).send({ subject: `Isolation ticket ${uid()}`, message: 'Need help with my license', priority: 'HIGH', licenseId: hubLicense.id }).expect(201);
    assert.match(mine.body.number, /^TCK-\d+$/);
    assert.equal(mine.body.licenseId, hubLicense.id);
    const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: mine.body.id }, include: { messages: true } });
    assert.equal(row.contactId, hubLicense.contactId);
    assert.equal(row.source, 'PORTAL');
    assert.equal(row.priority, 'HIGH');
    assert.equal(row.messages.length, 1);
    assert.equal(row.messages[0]!.authorType, 'CONTACT');
    assert.equal(row.messages[0]!.isInternal, false);

    const hybridTicket = await t.http.post('/api/client-hub/tickets').set(hybridClient.auth).send({ subject: `Hosting ticket ${uid()}`, message: 'Server is slow', hostingSubscriptionId: hybridSub.id }).expect(201);

    const hubList = await t.http.get('/api/client-hub/tickets').set(hubClient.auth).expect(200);
    const hybridList = await t.http.get('/api/client-hub/tickets').set(hybridClient.auth).expect(200);
    assert.ok(hubList.body.items.some((x: { id: string }) => x.id === mine.body.id));
    assert.ok(!hubList.body.items.some((x: { id: string }) => x.id === hybridTicket.body.id));
    assert.ok(hybridList.body.items.some((x: { id: string }) => x.id === hybridTicket.body.id));
    assert.ok(!hybridList.body.items.some((x: { id: string }) => x.id === mine.body.id));

    await t.http.post('/api/client-hub/tickets').set(hybridClient.auth).send({ subject: 'Not mine', message: 'x y z', licenseId: hubLicense.id }).expect(404);
    await t.http.post('/api/client-hub/tickets').set(hubClient.auth).send({ subject: 'Not mine', message: 'x y z', hostingSubscriptionId: hybridSub.id }).expect(404);
    await t.http.post('/api/client-hub/tickets').set(hubClient.auth).send({ subject: 'no', message: 'x' }).expect(400);
  });

  it('staff accounts are refused on the client hub (no row scope to apply) and anonymous callers get 401', async () => {
    assert.equal((await t.http.get('/api/client-hub/licenses').set(admin.auth).expect(403)).body.code, 'CLIENT_ONLY');
    assert.equal((await t.http.get('/api/client-hub/overview').set(admin.auth).expect(403)).body.code, 'CLIENT_ONLY');
    await t.http.get('/api/client-hub/licenses').expect(401);
  });

  it('a brand-new customer starts empty and only ever sees their own purchases', async () => {
    const fresh = await registerBuyer();
    const empty = await t.http.get('/api/client-hub/licenses').set(fresh.session.auth).expect(200);
    assert.equal(empty.body.meta.total, 0);
    const ov = await t.http.get('/api/client-hub/overview').set(fresh.session.auth).expect(200);
    assert.equal(ov.body.licenses.total, 0);
    assert.equal(ov.body.invoices.unpaidCount, 0);
    const co = await t.http.post('/api/public/orders').send(checkoutBody(fresh.email)).expect(201);
    const inv = await t.http.get('/api/client-hub/invoices').set(fresh.session.auth).expect(200);
    assert.deepEqual(inv.body.items.map((i: { number: string }) => i.number), [co.body.invoiceNumber]);
    assert.equal((await t.http.get('/api/client-hub/overview').set(fresh.session.auth).expect(200)).body.invoices.unpaidCount, 1);
  });
});

// ================================================================== RBAC + admin back-office

describe('RBAC', () => {
  it('CLIENT users cannot call any admin endpoint; anonymous callers get 401', async () => {
    const calls: [string, string][] = [
      ['get', '/api/licensing/quote-requests'], ['get', '/api/licensing/orders'], ['get', '/api/licensing/licenses'], ['get', '/api/licensing/releases'], ['get', '/api/licensing/hosting'],
      ['get', '/api/licensing/pricing/plans'], ['get', '/api/licensing/pricing/addons'],
    ];
    for (const [method, url] of calls) {
      const res = await (t.http as never as Record<string, (u: string) => import('supertest').Test>)[method]!(url).set(hubClient.auth).expect(403);
      assert.equal(res.body.code, 'MISSING_PERMISSION', url);
      await (t.http as never as Record<string, (u: string) => import('supertest').Test>)[method]!(url).expect(401);
    }
    await t.http.post('/api/licensing/pricing/plans').set(hubClient.auth).send({ key: 'hack', model: 'PERPETUAL_LICENSE', name: 'Hack' }).expect(403);
    await t.http.post('/api/licensing/licenses/x/revoke').set(hubClient.auth).send({ reason: 'abc' }).expect(403);
    await t.http.post('/api/licensing/orders/x/issue-license').set(hubClient.auth).send({}).expect(403);
    await t.http.patch('/api/licensing/hosting/x').set(hubClient.auth).send({ status: 'ACTIVE' }).expect(403);
  });

  it('a tenant without the LICENSING module is blocked even with the role permission', async () => {
    const owner = await login(t, DEMO.owner);
    const res = await t.http.get('/api/licensing/orders').set(owner.auth).expect(403);
    assert.equal(res.body.code, 'MODULE_DISABLED');
  });

  it('platform staff can use the back-office; the public endpoints need no auth', async () => {
    for (const url of ['/api/licensing/quote-requests', '/api/licensing/orders', '/api/licensing/licenses', '/api/licensing/releases', '/api/licensing/hosting', '/api/licensing/pricing/plans', '/api/licensing/pricing/addons']) {
      const res = await t.http.get(url).set(admin.auth).expect(200);
      assert.ok(Array.isArray(res.body) || Array.isArray(res.body.items), url);
    }
    await t.http.get('/api/public/plans').expect(200);
  });
});

describe('admin back-office', () => {
  it('quote requests: list, search, get, assign and change status', async () => {
    const email = `crm-${uid()}@example.test`;
    const q = await t.http.post('/api/public/quote-requests').send({ planKey: 'perpetual-enterprise', companyName: `Admin Quote ${uid()}`, contactName: 'Ann Admin', email }).expect(201);
    const list = await t.http.get(`/api/licensing/quote-requests?q=${encodeURIComponent(email)}`).set(admin.auth).expect(200);
    assert.equal(list.body.meta.total, 1);
    const id = list.body.items[0].id;
    assert.equal(list.body.items[0].number, q.body.reference);
    assert.equal(list.body.items[0].plan.key, 'perpetual-enterprise');

    const patched = await t.http.patch(`/api/licensing/quote-requests/${id}`).set(admin.auth).send({ status: 'CONTACTED', assignedToId: admin.userId }).expect(200);
    assert.equal(patched.body.status, 'CONTACTED');
    assert.equal(patched.body.assignedToId, admin.userId);
    await t.http.patch(`/api/licensing/quote-requests/${id}`).set(admin.auth).send({ assignedToId: 'not-a-member' }).expect(400);
    await t.http.patch(`/api/licensing/quote-requests/${id}`).set(admin.auth).send({ status: 'BOGUS' }).expect(400);
    const filtered = await t.http.get('/api/licensing/quote-requests?status=CONTACTED').set(admin.auth).expect(200);
    assert.ok(filtered.body.items.some((x: { id: string }) => x.id === id));
    const one = await t.http.get(`/api/licensing/quote-requests/${id}`).set(admin.auth).expect(200);
    assert.equal(one.body.email, email);
    await t.http.get('/api/licensing/quote-requests/nope').set(admin.auth).expect(404);
    const cleared = await t.http.patch(`/api/licensing/quote-requests/${id}`).set(admin.auth).send({ assignedToId: null }).expect(200);
    assert.equal(cleared.body.assignedToId, null);
  });

  it('orders and licenses: list, filter, search and detail', async () => {
    const b = await buyPerpetual();
    const orders = await t.http.get(`/api/licensing/orders?q=${b.order.orderNumber}`).set(admin.auth).expect(200);
    assert.equal(orders.body.items.length, 1);
    assert.equal(orders.body.items[0].invoice.status, 'PAID');
    assert.equal(orders.body.items[0].plan.key, 'perpetual-standard');
    assert.equal(orders.body.items[0].customerNotes, undefined);
    assert.equal(orders.body.items[0].checkout.country, 'TL');
    const detail = await t.http.get(`/api/licensing/orders/${orders.body.items[0].id}`).set(admin.auth).expect(200);
    assert.equal(detail.body.issuedLicenses[0].key, b.license.key);
    assert.equal(detail.body.items[0].kind, 'LICENSE');
    assert.equal((await t.http.get('/api/licensing/orders?status=ACTIVE&kind=NEW').set(admin.auth).expect(200)).body.items.every((o: { status: string }) => o.status === 'ACTIVE'), true);

    const lics = await t.http.get(`/api/licensing/licenses?q=${b.license.key}`).set(admin.auth).expect(200);
    assert.equal(lics.body.items.length, 1);
    assert.equal(lics.body.items[0].contact.email, b.buyer.email);
    const lic = await t.http.get(`/api/licensing/licenses/${b.license.id}`).set(admin.auth).expect(200);
    assert.equal(lic.body.plan.key, 'perpetual-standard');
    assert.equal(lic.body.originOrder.number, b.order.orderNumber);

    // staff can free a slot
    await t.http.post('/api/public/licenses/check').send({ key: b.license.key, domain: 'free.example.com' }).expect(200);
    const act = await t.prisma.licenseActivation.findFirstOrThrow({ where: { licenseId: b.license.id } });
    const freed = await t.http.delete(`/api/licensing/licenses/${b.license.id}/activations/${act.id}`).set(admin.auth).expect(200);
    assert.equal(freed.body.status, 'DEACTIVATED');
  });

  it('releases: update, unpublish, delete and artifact removal', async () => {
    const version = `6.${Date.now() % 1_000_000}.${Math.floor(Math.random() * 1000)}`;
    const rel = await t.http.post('/api/licensing/releases').set(admin.auth).send({ version, channel: 'BETA' }).expect(201);
    assert.equal(rel.body.channel, 'BETA');
    const upd = await t.http.patch(`/api/licensing/releases/${rel.body.id}`).set(admin.auth).send({ title: 'Renamed', releaseNotes: 'n' }).expect(200);
    assert.equal(upd.body.title, 'Renamed');
    assert.equal(upd.body.version, version);
    const art = await t.http.post(`/api/licensing/releases/${rel.body.id}/artifacts`).set(admin.auth).send({ kind: 'DOCUMENTATION', filename: 'docs.pdf', storageKey: `${version}/docs.pdf`, sizeBytes: 10, sha256: 'a'.repeat(64) }).expect(201);
    await t.http.post(`/api/licensing/releases/${rel.body.id}/publish`).set(admin.auth).send({}).expect(200);
    await t.http.post(`/api/licensing/releases/${rel.body.id}/unpublish`).set(admin.auth).send({}).expect(200);
    await t.http.delete(`/api/licensing/releases/${rel.body.id}/artifacts/${art.body.id}`).set(admin.auth).expect(200);
    await t.http.delete(`/api/licensing/releases/${rel.body.id}`).set(admin.auth).expect(200);
    await t.http.get(`/api/licensing/releases/${rel.body.id}`).set(admin.auth).expect(404);
    const listed = await t.http.get('/api/licensing/releases?published=true').set(admin.auth).expect(200);
    assert.ok(listed.body.items.every((r: { isPublished: boolean }) => r.isPublished));
  });

  it('pricing: plans, prices and add-ons CRUD (and protection of plans in use)', async () => {
    const key = `test-plan-${uid()}`;
    const plan = await t.http.post('/api/licensing/pricing/plans').set(admin.auth).send({ key, model: 'PERPETUAL_LICENSE', name: 'Test Plan', features: ['a', 'b'], maxInstallations: 3, includedUpdateMonths: 6 }).expect(201);
    assert.equal(plan.body.isActive, true);
    assert.equal((await t.http.post('/api/licensing/pricing/plans').set(admin.auth).send({ key, model: 'PERPETUAL_LICENSE', name: 'Dup' }).expect(409)).body.code, 'PLAN_KEY_TAKEN');
    await t.http.post('/api/licensing/pricing/plans').set(admin.auth).send({ key: 'Bad Key!', model: 'PERPETUAL_LICENSE', name: 'x y' }).expect(400);

    const price = await t.http.post(`/api/licensing/pricing/plans/${plan.body.id}/prices`).set(admin.auth).send({ kind: 'LICENSE_ONE_TIME', amount: '999.5' }).expect(200);
    assert.equal(price.body.amount, '999.5');
    const again = await t.http.post(`/api/licensing/pricing/plans/${plan.body.id}/prices`).set(admin.auth).send({ kind: 'LICENSE_ONE_TIME', amount: 1000 }).expect(200);
    assert.equal(again.body.id, price.body.id, 'upsert by plan + kind + currency');
    const publicNow = await t.http.get('/api/public/plans').expect(200);
    assert.ok(publicNow.body.plans.some((p: { key: string }) => p.key === key), 'a plan with its required price is offered');
    await t.http.patch(`/api/licensing/pricing/prices/${price.body.id}`).set(admin.auth).send({ isActive: false }).expect(200);
    assert.ok(!(await t.http.get('/api/public/plans').expect(200)).body.plans.some((p: { key: string }) => p.key === key), 'a plan whose only price is inactive cannot be sold, so it is not offered');
    await t.http.patch(`/api/licensing/pricing/prices/${price.body.id}`).set(admin.auth).send({ isActive: true }).expect(200);
    await t.http.patch(`/api/licensing/pricing/plans/${plan.body.id}`).set(admin.auth).send({ isActive: false, name: 'Test Plan 2' }).expect(200);
    assert.ok(!(await t.http.get('/api/public/plans').expect(200)).body.plans.some((p: { key: string }) => p.key === key), 'inactive plans are hidden from the public catalog');
    assert.equal((await t.http.post('/api/public/orders').send(checkoutBody(`inactive-${uid()}@example.test`, { planKey: key })).expect(400)).body.code, 'UNKNOWN_PLAN');

    await t.http.delete(`/api/licensing/pricing/prices/${price.body.id}`).set(admin.auth).expect(200);
    await t.http.delete(`/api/licensing/pricing/plans/${plan.body.id}`).set(admin.auth).expect(200);
    const used = await t.prisma.pricingPlan.findFirstOrThrow({ where: { organizationId: platformId, key: 'perpetual-standard' } });
    assert.equal((await t.http.delete(`/api/licensing/pricing/plans/${used.id}`).set(admin.auth).expect(409)).body.code, 'PLAN_IN_USE');

    const akey = `addon-${uid()}`;
    const addon = await t.http.post('/api/licensing/pricing/addons').set(admin.auth).send({ key: akey, name: 'Test add-on', amount: '25', unit: 'flat', appliesTo: 'PERPETUAL_LICENSE' }).expect(201);
    assert.equal(addon.body.kind, 'ONE_TIME');
    assert.equal((await t.http.post('/api/licensing/pricing/addons').set(admin.auth).send({ key: akey, name: 'Dup', amount: '1' }).expect(409)).body.code, 'ADDON_KEY_TAKEN');
    const upd = await t.http.patch(`/api/licensing/pricing/addons/${addon.body.id}`).set(admin.auth).send({ amount: '30', isActive: false }).expect(200);
    assert.equal(upd.body.amount, '30');
    assert.ok((await t.http.get('/api/licensing/pricing/addons').set(admin.auth).expect(200)).body.some((a: { key: string }) => a.key === akey));
    await t.http.delete(`/api/licensing/pricing/addons/${addon.body.id}`).set(admin.auth).expect(200);
    await t.http.delete('/api/licensing/pricing/addons/nope').set(admin.auth).expect(404);
  });
});

// ================================================================== review regressions

describe('review regressions', () => {
  it('an Idempotency-Key cannot be replayed for a different purchase (plan, add-ons...) by the same buyer', async () => {
    const email = `idem-diff-${uid()}@example.test`;
    const key = `key-${uid()}-${uid()}`;
    const first = await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email)).expect(201);
    // same key + same email + same purchase: replay
    assert.deepEqual((await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email)).expect(201)).body, first.body);
    // same key + same email but another plan / add-ons: must not silently return the first order
    const other = await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email, { planKey: 'perpetual-enterprise' })).expect(409);
    assert.equal(other.body.code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await t.http.post('/api/public/orders').set('Idempotency-Key', key).send(checkoutBody(email, { addons: { 'extra-installation': 1 } })).expect(409)).body.code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(await t.prisma.licenseOrder.count({ where: { organizationId: platformId, contact: { email } } }), 1);
  });

  it('suspending a license twice (suspend, reactivate, suspend) emits a webhook for every transition', async () => {
    const b = await buyPerpetual();
    const hooks = () => t.prisma.webhookDelivery.findMany({ where: { endpointId: webhookEndpointId, event: 'license.revoked', payload: { path: ['data', 'licenseId'], equals: b.license.id } } });
    await t.http.post(`/api/licensing/licenses/${b.license.id}/suspend`).set(admin.auth).send({ reason: 'first dispute' }).expect(200);
    await t.http.post(`/api/licensing/licenses/${b.license.id}/reactivate`).set(admin.auth).send({}).expect(200);
    await new Promise((r) => setTimeout(r, 5));
    await t.http.post(`/api/licensing/licenses/${b.license.id}/suspend`).set(admin.auth).send({ reason: 'second dispute' }).expect(200);
    const rows = await hooks();
    assert.equal(rows.length, 2, 'the second suspension is not swallowed by the unique (endpoint, eventId) delivery key');
    assert.deepEqual(rows.map((h) => (h.payload as { data: { reason: string } }).data.reason).sort(), ['first dispute', 'second dispute']);
  });

  it('a cancelled hosting subscription cannot be put back to ACTIVE (its recurring invoice stays cancelled)', async () => {
    const buyer = await registerBuyer('cancelled-host');
    const co = await t.http.post('/api/public/orders').send(checkoutBody(buyer.email, { planKey: 'managed-business', interval: 'ANNUAL' })).expect(201);
    await payAndConfirm(co.body.payToken);
    const order = await t.prisma.licenseOrder.findFirstOrThrow({ where: { number: co.body.orderNumber } });
    const sub = await t.prisma.hostingSubscription.findFirstOrThrow({ where: { orderId: order.id } });
    await t.http.patch(`/api/licensing/hosting/${sub.id}`).set(admin.auth).send({ status: 'CANCELLED' }).expect(200);
    const back = await t.http.patch(`/api/licensing/hosting/${sub.id}`).set(admin.auth).send({ status: 'ACTIVE' }).expect(409);
    assert.equal(back.body.code, 'SUBSCRIPTION_CANCELLED');
    const row = await t.prisma.hostingSubscription.findUniqueOrThrow({ where: { id: sub.id }, include: { recurringInvoice: true } });
    assert.equal(row.status, 'CANCELLED');
    assert.equal(row.recurringInvoice!.status, 'CANCELLED');
    // non-status edits of a cancelled subscription are still fine
    await t.http.patch(`/api/licensing/hosting/${sub.id}`).set(admin.auth).send({ slaTier: 'gold' }).expect(200);
  });

  it('null / numeric dates are rejected instead of becoming 1970-01-01', async () => {
    const b = await buyPerpetual();
    const before = await t.prisma.license.findUniqueOrThrow({ where: { id: b.license.id } });
    for (const bad of [null, 0, true, '']) {
      await t.http.patch(`/api/licensing/licenses/${b.license.id}`).set(admin.auth).send({ updatesUntil: bad }).expect(400);
    }
    const after = await t.prisma.license.findUniqueOrThrow({ where: { id: b.license.id } });
    assert.equal(after.updatesUntil.getTime(), before.updatesUntil.getTime());
    await t.http.patch(`/api/licensing/licenses/${b.license.id}`).set(admin.auth).send({ updatesUntil: '2031-05-06' }).expect(200);
    assert.equal(iso((await t.prisma.license.findUniqueOrThrow({ where: { id: b.license.id } })).updatesUntil), '2031-05-06');
  });
});
