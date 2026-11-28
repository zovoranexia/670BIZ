import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, uid, type Session, type TestApp } from './helpers.js';

/** Regression tests from the full code review of invoicing, payments and POS (reviewer C). */
let t: TestApp;
let owner: Session;
let accountant: Session;
let sales: Session;
let ctx: { contactId: string; bankId: string; taxId: string; orgId: string };

const dec = (v: unknown) => Number(String(v));
const stripeSig = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
async function newInvoice(session: Session, lines: object[], extra: object = {}) {
  return (await t.http.post('/api/invoices').set(session.auth).send({ contactId: ctx.contactId, lines, ...extra }).expect(201)).body;
}
async function issued(session: Session, lines: object[], extra: object = {}) {
  const d = await newInvoice(session, lines, extra);
  const sent = await t.http.post(`/api/invoices/${d.id}/send`).set(session.auth).expect(200);
  return sent.body as { id: string; payUrl: string; total: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Holds the invoice row lock while `fire` starts requests, so every request has passed its pre-lock reads and is
 * waiting on the lock when it is released: a deterministic replay of the concurrent-request race.
 */
async function withInvoiceLocked<T>(invoiceId: string, fire: () => Promise<T>, holdMs = 2500): Promise<T> {
  let locked!: () => void;
  const gotLock = new Promise<void>((r) => (locked = r));
  const holder = t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE`;
    locked();
    await sleep(holdMs);
  }, { timeout: holdMs + 20_000 });
  await gotLock;
  const pending = fire();
  await holder;
  return pending;
}

before(async () => {
  t = await boot();
  [owner, accountant, sales] = await Promise.all([login(t, DEMO.owner), login(t, DEMO.accountant), login(t, DEMO.sales)]);
  const org = owner.orgId;
  ctx = {
    orgId: org,
    contactId: (await t.prisma.contact.findFirstOrThrow({ where: { organizationId: org, name: 'Dili Trading Lda' } })).id,
    bankId: (await t.prisma.bankAccount.findFirstOrThrow({ where: { organizationId: org, isDefault: true } })).id,
    taxId: (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: org, name: 'Sample Tax (10%)' } })).id,
  };
});
after(async () => {
  await t.close();
});

describe('money cannot be over-refunded or over-credited by concurrent requests', () => {
  it('concurrent refunds of one payment never exceed the amount paid', async () => {
    const d = await issued(accountant, [{ description: 'Refund race', quantity: 1, unitPrice: 100 }]);
    const pay = await t.http.post(`/api/invoices/${d.id}/payments`).set(accountant.auth).send({ amount: '100', method: 'BANK_TRANSFER', bankAccountId: ctx.bankId }).expect(201);
    const attempts = await withInvoiceLocked(d.id, () => Promise.all(Array.from({ length: 3 }, () => t.http.post(`/api/payments/${pay.body.paymentId}/refund`).set(accountant.auth).send({ amount: '60' }))));
    assert.equal(attempts.filter((r) => r.status === 201).length, 1, 'only one 60.00 refund fits into a 100.00 payment');
    const refunded = await t.prisma.payment.aggregate({ where: { refundOfPaymentId: pay.body.paymentId }, _sum: { amount: true } });
    assert.equal(dec(refunded._sum.amount), 60);
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(dec(inv.amountPaid), 40);
    assert.equal(dec(inv.balanceDue), 60);
  });

  it('a credit note cannot be applied beyond its balance by concurrent requests', async () => {
    const d = await issued(accountant, [{ description: 'Credit race', quantity: 1, unitPrice: 200 }]);
    const cn = await t.http.post('/api/credit-notes').set(accountant.auth).send({ contactId: ctx.contactId, invoiceId: d.id, lines: [{ description: 'Return', quantity: 1, unitPrice: 50 }] }).expect(201);
    await t.http.post(`/api/credit-notes/${cn.body.id}/issue`).set(accountant.auth).expect(200);
    const attempts = await withInvoiceLocked(d.id, () => Promise.all(Array.from({ length: 3 }, () => t.http.post(`/api/credit-notes/${cn.body.id}/apply`).set(accountant.auth).send({ invoiceId: d.id, amount: '50' }))));
    assert.equal(attempts.filter((r) => r.status === 200).length, 1, 'a 50.00 credit applies once');
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(dec(inv.amountCredited), 50);
    assert.equal(dec(inv.balanceDue), 150);
    const row = await t.prisma.creditNote.findUniqueOrThrow({ where: { id: cn.body.id } });
    assert.equal(dec(row.balance), 0);
    assert.equal(dec(row.amountApplied), 50);
  });
});

describe('card gateway webhooks', () => {
  const secret = 'whsec_review_c_secret';
  let configId: string;
  const post = (body: string) => t.http.post(`/api/webhooks/gateways/STRIPE/${configId}`).set('Content-Type', 'application/json').set('Stripe-Signature', stripeSig(secret, body)).send(body);
  const makeTx = async (unitPrice: string, withTax = false) => {
    const d = await issued(owner, [{ description: 'Stripe', quantity: 1, unitPrice, ...(withTax ? { taxRateId: ctx.taxId } : {}) }]);
    const sessionId = `cs_rc_${uid()}`;
    const tx = await t.prisma.gatewayTransaction.create({ data: { organizationId: ctx.orgId, gatewayConfigId: configId, provider: 'STRIPE', type: 'CHARGE', status: 'PENDING', externalId: sessionId, amount: d.total, currencyCode: 'USD', idempotencyKey: `rc:${uid()}`, request: { invoiceId: d.id } } });
    return { invoiceId: d.id, txId: tx.id, sessionId, total: dec(d.total) };
  };
  const completed = (x: { txId: string; sessionId: string }, cents: number, currency = 'usd') => JSON.stringify({ id: `evt_${uid()}`, type: 'checkout.session.completed', data: { object: { id: x.sessionId, payment_status: 'paid', amount_total: cents, currency, metadata: { gatewayTransactionId: x.txId } } } });

  before(async () => {
    const cfg = await t.http.post('/api/gateways').set(owner.auth).send({ provider: 'STRIPE', displayName: `Stripe RC ${uid()}`, mode: 'TEST', isActive: true, credentials: { secretKey: 'sk_test_x', webhookSecret: secret }, supportedCurrencies: ['USD'] }).expect(201);
    configId = cfg.body.id;
  });
  after(async () => {
    await t.prisma.paymentGatewayConfig.update({ where: { id: configId }, data: { isActive: false } });
  });

  it('settles an invoice whose total has sub-cent digits (the provider can only collect whole cents)', async () => {
    const x = await makeTx('10.55', true); // 10.55 + 10% tax (1.055) = 11.605
    assert.equal(x.total, 11.605);
    await post(completed(x, 1161)).expect(200); // Stripe was asked for 1161 cents
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoiceId } });
    assert.equal(inv.status, 'PAID');
    assert.equal(dec(inv.balanceDue), 0);
  });

  it('rejects an event whose currency differs from the one we charged, without touching money', async () => {
    const x = await makeTx('40');
    const res = await post(completed(x, 4000, 'eur')).expect(409);
    assert.equal(res.body.code, 'CURRENCY_MISMATCH');
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoiceId } })).status, 'SENT');
    await post(completed(x, 4000)).expect(200); // the genuine event still settles
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoiceId } })).status, 'PAID');
  });

  it('still rejects a real amount mismatch', async () => {
    const x = await makeTx('55');
    await post(completed(x, 5400)).expect(409);
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoiceId } })).status, 'SENT');
  });

  it('a declined attempt followed by a successful retry in the same checkout still records the payment', async () => {
    const x = await makeTx('30');
    const failed = JSON.stringify({ id: `evt_${uid()}`, type: 'payment_intent.payment_failed', data: { object: { id: `pi_${uid()}`, metadata: { gatewayTransactionId: x.txId }, last_payment_error: { message: 'Your card was declined.' } } } });
    await post(failed).expect(200);
    assert.equal((await t.prisma.gatewayTransaction.findUniqueOrThrow({ where: { id: x.txId } })).status, 'FAILED');
    await post(completed(x, 3000)).expect(200); // customer retried with another card and was charged
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: x.invoiceId } });
    assert.equal(inv.status, 'PAID', 'the money Stripe collected is recorded');
    assert.equal((await t.prisma.gatewayTransaction.findUniqueOrThrow({ where: { id: x.txId } })).status, 'SUCCEEDED');
  });
});

describe('public pay link', () => {
  it('paying again after a full refund starts a new transaction instead of reusing the settled one', async () => {
    const d = await issued(owner, [{ description: 'Pay twice', quantity: 1, unitPrice: 120 }]);
    const token = d.payUrl.split('/pay/')[1]!;
    const methods = (await t.http.get(`/api/public/pay/${token}`).expect(200)).body.methods as { id: string; provider: string }[];
    const bank = methods.find((m) => m.provider === 'BANK_TRANSFER')!;
    const first = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(200);
    const c1 = await t.http.post(`/api/gateways/transactions/${first.body.transactionId}/confirm`).set(accountant.auth).send({}).expect(200);
    assert.equal(c1.body.created, true);
    await t.http.post(`/api/payments/${c1.body.paymentId}/refund`).set(accountant.auth).send({ amount: '120' }).expect(201);
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).status, 'SENT');

    const second = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(200);
    assert.notEqual(second.body.transactionId, first.body.transactionId, 'a settled transaction is never reused');
    const again = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(200);
    assert.equal(again.body.transactionId, second.body.transactionId, 're-clicking still returns the same pending transaction');
    const c2 = await t.http.post(`/api/gateways/transactions/${second.body.transactionId}/confirm`).set(accountant.auth).send({}).expect(200);
    assert.equal(c2.body.created, true, 'the second payment is really recorded');
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(inv.status, 'PAID');
    assert.equal(dec(inv.amountPaid), 120);
  });

  it('refuses a gateway that does not support the invoice currency', async () => {
    const cfg = await t.http.post('/api/gateways').set(owner.auth).send({ provider: 'LOCAL_QR', displayName: `EUR only ${uid()}`, isActive: true, supportedCurrencies: ['EUR'] }).expect(201);
    try {
      const d = await issued(owner, [{ description: 'Currency gate', quantity: 1, unitPrice: 10 }]);
      const token = d.payUrl.split('/pay/')[1]!;
      const methods = (await t.http.get(`/api/public/pay/${token}`).expect(200)).body.methods as { id: string }[];
      assert.ok(!methods.some((m) => m.id === cfg.body.id), 'not offered');
      const res = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: cfg.body.id }).expect(400);
      assert.equal(res.body.code, 'GATEWAY_NOT_AVAILABLE');
    } finally {
      await t.prisma.paymentGatewayConfig.update({ where: { id: cfg.body.id }, data: { isActive: false } });
    }
  });
});

describe('document edits', () => {
  it('a draft invoice cannot be edited into a due date before its issue date', async () => {
    const d = await newInvoice(sales, [{ description: 'Dates', quantity: 1, unitPrice: 10 }], { issueDate: '2026-03-10', dueDate: '2026-03-20' });
    const bad = await t.http.patch(`/api/invoices/${d.id}`).set(sales.auth).send({ dueDate: '2026-03-01' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_DUE_DATE');
    await t.http.patch(`/api/invoices/${d.id}`).set(sales.auth).send({ issueDate: '2026-03-25' }).expect(400); // would leave due (03-20) before issue
    const ok = await t.http.patch(`/api/invoices/${d.id}`).set(sales.auth).send({ issueDate: '2026-03-12', dueDate: '2026-04-12' }).expect(200);
    assert.equal(ok.body.issueDate.slice(0, 10), '2026-03-12');
    assert.equal(ok.body.dueDate.slice(0, 10), '2026-04-12');
  });

  it('a draft quote saves its issue date and can have its notes cleared', async () => {
    const q = await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, issueDate: '2026-02-01', expiryDate: '2026-03-01', notes: 'keep me', lines: [{ description: 'Proposal', quantity: 1, unitPrice: 75 }] }).expect(201);
    const moved = await t.http.patch(`/api/quotes/${q.body.id}`).set(sales.auth).send({ issueDate: '2026-02-10', expiryDate: '2026-03-10' }).expect(200);
    assert.equal(moved.body.issueDate.slice(0, 10), '2026-02-10', 'issueDate from the edit form is saved');
    const cleared = await t.http.patch(`/api/quotes/${q.body.id}`).set(sales.auth).send({ notes: '' }).expect(200);
    assert.equal(cleared.body.notes, '');
    const bad = await t.http.patch(`/api/quotes/${q.body.id}`).set(sales.auth).send({ expiryDate: '2026-02-01' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_EXPIRY_DATE');
    await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, issueDate: '2026-02-10', expiryDate: '2026-02-01', lines: [{ description: 'x', quantity: 1, unitPrice: 1 }] }).expect(400);
  });

  it('a recurring schedule rejects products that do not exist instead of failing on every run', async () => {
    const start = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const res = await t.http.post('/api/recurring-invoices').set(accountant.auth).send({ name: `Ghost ${uid()}`, contactId: ctx.contactId, startDate: start, lines: [{ productId: `ghost-${uid()}`, description: 'Ghost', quantity: 1, unitPrice: 5 }] });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'PRODUCT_NOT_FOUND');
  });
});

/** Holds a row lock on `table` while `fire` starts requests, then runs `during` (inside the lock) and releases it. */
async function withRowLocked<T>(table: 'Quote', id: string, during: (tx: { $executeRaw: typeof t.prisma.$executeRaw }) => Promise<void>, fire: () => Promise<T>, holdMs = 15_000): Promise<T> {
  let locked!: () => void;
  const gotLock = new Promise<void>((r) => (locked = r));
  const holder = t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Quote" WHERE "id" = ${id} FOR UPDATE`;
    locked();
    // Wait until a request is really blocked on this row (it has passed its pre-lock reads), then change the row.
    for (let i = 0; i < 60; i++) {
      const waiting = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%"Quote"%' AND pid <> pg_backend_pid()`;
      if (Number(waiting[0]?.n ?? 0) > 0) break;
      await sleep(250);
    }
    await during(tx as never);
  }, { timeout: holdMs + 20_000 });
  await gotLock;
  const pending = Promise.resolve(fire()); // supertest requests are lazy: .then() is what sends them
  await holder;
  return pending;
}

describe('quote status transitions are conditional', () => {
  const newSentQuote = async () => {
    const q = await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, lines: [{ description: 'Race quote', quantity: 1, unitPrice: 20 }] }).expect(201);
    const sent = await t.http.post(`/api/quotes/${q.body.id}/send`).set(sales.auth).expect(200);
    return { id: q.body.id as string, token: sent.body.publicToken as string, number: q.body.number as string };
  };

  it('a public accept that races a staff decline cannot turn DECLINED into ACCEPTED', async () => {
    const q = await newSentQuote();
    const res = await withRowLocked('Quote', q.id, async (tx) => { await tx.$executeRaw`UPDATE "Quote" SET "status" = 'DECLINED' WHERE "id" = ${q.id}`; }, () => t.http.post(`/api/public/quotes/${q.token}/accept`));
    assert.equal(res.status, 409);
    assert.equal((await t.prisma.quote.findUniqueOrThrow({ where: { id: q.id } })).status, 'DECLINED');
    await t.http.post(`/api/public/quotes/${q.token}/accept`).expect(409);
  });

  it('a conversion that races a decline loses and leaves no orphan draft invoice', async () => {
    const q = await newSentQuote();
    const res = await withRowLocked('Quote', q.id, async (tx) => { await tx.$executeRaw`UPDATE "Quote" SET "status" = 'DECLINED' WHERE "id" = ${q.id}`; }, () => t.http.post(`/api/quotes/${q.id}/convert`).set(sales.auth));
    assert.equal(res.status, 409);
    const row = await t.prisma.quote.findUniqueOrThrow({ where: { id: q.id } });
    assert.equal(row.status, 'DECLINED');
    assert.equal(row.convertedInvoiceId, null);
    assert.equal(await t.prisma.invoice.count({ where: { organizationId: ctx.orgId, reference: q.number, status: { not: 'VOID' } } }), 0, 'no live draft invoice from the failed conversion');
  });
});

describe('billed time is released when its invoice lines go away', () => {
  async function billedDraft() {
    const project = await t.http.post('/api/work/projects').set(owner.auth).send({ name: `Bill ${uid()}`, contactId: ctx.contactId, billingType: 'TIME_AND_MATERIAL', hourlyRate: '50' }).expect(201);
    const entry = await t.prisma.timeEntry.create({ data: { organizationId: ctx.orgId, userId: owner.userId, projectId: project.body.id, workDate: new Date('2025-02-03T00:00:00Z'), durationMinutes: 120, isBillable: true, status: 'APPROVED', hourlyRate: 50 } });
    const billed = await t.http.post(`/api/work/projects/${project.body.id}/bill-time`).set(owner.auth).send({}).expect(201);
    const row = await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } });
    assert.equal(row.status, 'BILLED');
    assert.ok(row.invoiceLineId);
    return { entryId: entry.id, projectId: project.body.id as string, invoiceId: billed.body.id as string };
  }

  it('voiding the invoice makes the time billable again', async () => {
    const b = await billedDraft();
    await t.http.post(`/api/invoices/${b.invoiceId}/void`).set(accountant.auth).send({ reason: 'billed by mistake' }).expect(200);
    const row = await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: b.entryId } });
    assert.equal(row.status, 'APPROVED');
    assert.equal(row.invoiceLineId, null);
    await t.http.post(`/api/work/projects/${b.projectId}/bill-time`).set(owner.auth).send({}).expect(201); // billable again
  });

  it('replacing the lines of the draft invoice releases the time', async () => {
    const b = await billedDraft();
    await t.http.patch(`/api/invoices/${b.invoiceId}`).set(owner.auth).send({ lines: [{ description: 'Hand-written line', quantity: 1, unitPrice: 10 }] }).expect(200);
    const row = await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: b.entryId } });
    assert.equal(row.status, 'APPROVED');
    assert.equal(row.invoiceLineId, null);
  });
});
