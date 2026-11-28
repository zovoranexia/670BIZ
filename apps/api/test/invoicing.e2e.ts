import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
let accountant: Session;
let sales: Session;
let staff: Session;
let ctx: { contactId: string; bankId: string; taxId: string; warehouseId: string; productId: string; orgId: string };

const today = () => new Date().toISOString().slice(0, 10);
const dec = (v: unknown) => Number(String(v));

async function ledgerAr(): Promise<number> {
  const tb = await t.http.get('/api/accounting/reports/trial-balance').set(owner.auth).expect(200);
  const ar = tb.body.lines.find((l: { code: string }) => l.code === '1100');
  return ar ? dec(ar.debit) - dec(ar.credit) : 0;
}
async function sumInvoiceBalances(): Promise<number> {
  const rows = await t.prisma.invoice.findMany({ where: { organizationId: owner.orgId, status: { not: 'VOID' } }, select: { status: true, balanceDue: true } });
  return rows.filter((r) => r.status !== 'DRAFT').reduce((s, r) => s + dec(r.balanceDue), 0);
}
async function newInvoice(session: Session, lines: object[], extra: object = {}) {
  const res = await t.http.post('/api/invoices').set(session.auth).send({ contactId: ctx.contactId, lines, ...extra }).expect(201);
  return res.body;
}
const stripeSig = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;

before(async () => {
  t = await boot();
  [owner, accountant, sales, staff] = await Promise.all([login(t, DEMO.owner), login(t, DEMO.accountant), login(t, DEMO.sales), login(t, DEMO.staff)]);
  const org = owner.orgId;
  const contact = await t.prisma.contact.findFirstOrThrow({ where: { organizationId: org, name: 'Dili Trading Lda' } });
  const bank = await t.prisma.bankAccount.findFirstOrThrow({ where: { organizationId: org, isDefault: true } });
  const tax = await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: org, name: 'Sample Tax (10%)' } });
  const wh = await t.prisma.warehouse.findFirstOrThrow({ where: { organizationId: org, isDefault: true } });
  const inventory = await t.prisma.account.findFirstOrThrow({ where: { organizationId: org, systemKey: 'INVENTORY' } });
  const product = await t.prisma.product.create({ data: { organizationId: org, sku: `E2E-${uid()}`, name: 'E2E Widget', type: 'PRODUCT', salePrice: 10, costPrice: 4, trackInventory: true, inventoryAccountId: inventory.id } });
  await t.prisma.stockLevel.create({ data: { organizationId: org, productId: product.id, warehouseId: wh.id, quantity: 10, averageCost: 4 } });
  ctx = { contactId: contact.id, bankId: bank.id, taxId: tax.id, warehouseId: wh.id, productId: product.id, orgId: org };
});
after(async () => {
  await t.close();
});

describe('invoice creation and exact decimal totals', () => {
  it('computes discount and tax with exact arithmetic and keeps a DRAFT placeholder number', async () => {
    // 3 x 19.99 = 59.97; 10% discount = 5.997; net 53.973; 10% tax = 5.3973; total 59.3703
    const inv = await newInvoice(sales, [{ description: 'Consulting', quantity: 3, unitPrice: '19.99', discountPercent: 10, taxRateId: ctx.taxId }]);
    assert.equal(inv.status, 'DRAFT');
    assert.match(inv.number, /^DRAFT-/);
    assert.equal(dec(inv.subtotal), 59.97);
    assert.equal(dec(inv.discountTotal), 5.997);
    assert.equal(dec(inv.taxTotal), 5.3973);
    assert.equal(dec(inv.total), 59.3703);
    assert.equal(dec(inv.balanceDue), 59.3703);
  });

  it('PATCH never resets fields the caller did not send (shipping survives a notes-only edit)', async () => {
    const inv = await newInvoice(sales, [{ description: 'Ship me', quantity: 1, unitPrice: 100 }], { shippingAmount: '12.50' });
    assert.equal(dec(inv.total), 112.5);
    const patched = await t.http.patch(`/api/invoices/${inv.id}`).set(sales.auth).send({ notes: 'only the notes changed' }).expect(200);
    assert.equal(dec(patched.body.shippingAmount), 12.5);
    assert.equal(dec(patched.body.total), 112.5);
    assert.equal(patched.body.notes, 'only the notes changed');
  });

  it('rejects bad input and enforces RBAC', async () => {
    await t.http.post('/api/invoices').set(sales.auth).send({ contactId: ctx.contactId, lines: [] }).expect(400);
    await t.http.post('/api/invoices').set(sales.auth).send({ contactId: ctx.contactId, lines: [{ description: 'x', quantity: -1, unitPrice: 5 }] }).expect(400);
    await t.http.post('/api/invoices').set(staff.auth).send({ contactId: ctx.contactId, lines: [{ description: 'x', unitPrice: 5 }] }).expect(403);
    await t.http.post('/api/invoices').set(sales.auth).send({ contactId: ctx.contactId, currencyCode: 'EUR', lines: [{ description: 'x', unitPrice: 5 }] }).expect(422);
  });
});

describe('issuing posts to the ledger atomically', () => {
  it('assigns a gap-free number, posts Dr AR / Cr Revenue / Cr Tax, creates the pay link', async () => {
    const draft = await newInvoice(sales, [{ description: 'Service', quantity: 2, unitPrice: 100, taxRateId: ctx.taxId }]);
    const sent = await t.http.post(`/api/invoices/${draft.id}/send`).set(sales.auth).expect(200);
    assert.equal(sent.body.status, 'SENT');
    assert.match(sent.body.number, /^INV-\d+$/);
    assert.ok(sent.body.payUrl?.includes('/pay/'));
    const entry = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: ctx.orgId, sourceType: 'INVOICE', sourceId: draft.id }, include: { lines: { include: { account: true } } } });
    const debit = entry.lines.reduce((s, l) => s + dec(l.debit), 0);
    const credit = entry.lines.reduce((s, l) => s + dec(l.credit), 0);
    assert.equal(debit, credit);
    assert.equal(dec(entry.lines.find((l) => l.account.systemKey === 'ACCOUNTS_RECEIVABLE')!.debit), 220);
    assert.equal(dec(entry.lines.find((l) => l.account.systemKey === 'TAX_PAYABLE')!.credit), 20);
    await t.http.post(`/api/invoices/${draft.id}/send`).set(sales.auth).send({}).expect(200); // re-send of an issued invoice is allowed (just emails again)
  });

  it('two concurrent issue requests produce exactly one journal entry', async () => {
    const draft = await newInvoice(owner, [{ description: 'Race', quantity: 1, unitPrice: 50 }]);
    const results = await Promise.allSettled([t.http.post(`/api/invoices/${draft.id}/send`).set(owner.auth), t.http.post(`/api/invoices/${draft.id}/send`).set(owner.auth)]);
    const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.status : 0)).sort();
    assert.ok(statuses.includes(200), 'one request succeeds');
    const entries = await t.prisma.journalEntry.count({ where: { organizationId: ctx.orgId, sourceType: 'INVOICE', sourceId: draft.id } });
    assert.equal(entries, 1, 'never double-posted');
  });

  it('tracked stock is reduced with COGS posted; insufficient stock rolls everything back (no number consumed)', async () => {
    const ok = await newInvoice(owner, [{ productId: ctx.productId, description: 'Widget', quantity: 4, unitPrice: 10 }]);
    const issued = await t.http.post(`/api/invoices/${ok.id}/send`).set(owner.auth).expect(200);
    const lvl = await t.prisma.stockLevel.findFirstOrThrow({ where: { productId: ctx.productId } });
    assert.equal(dec(lvl.quantity), 6);
    const cogs = await t.prisma.journalLine.findMany({ where: { entryId: issued.body.journalEntryId, account: { systemKey: 'COGS' } } });
    assert.equal(dec(cogs[0]!.debit), 16, '4 x average cost 4.00');

    const nextNumberBefore = (await t.prisma.numberSequence.findUniqueOrThrow({ where: { organizationId_key: { organizationId: ctx.orgId, key: 'INVOICE' } } })).nextNumber;
    const bad = await newInvoice(owner, [{ description: 'fine line', quantity: 1, unitPrice: 5 }, { productId: ctx.productId, description: 'Too many', quantity: 50, unitPrice: 10 }]);
    const fail = await t.http.post(`/api/invoices/${bad.id}/send`).set(owner.auth).expect(422);
    assert.equal(fail.body.code, 'INSUFFICIENT_STOCK');
    const after = await t.http.get(`/api/invoices/${bad.id}`).set(owner.auth).expect(200);
    assert.equal(after.body.status, 'DRAFT');
    assert.match(after.body.number, /^DRAFT-/);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: ctx.orgId, sourceType: 'INVOICE', sourceId: bad.id } }), 0);
    const nextNumberAfter = (await t.prisma.numberSequence.findUniqueOrThrow({ where: { organizationId_key: { organizationId: ctx.orgId, key: 'INVOICE' } } })).nextNumber;
    assert.equal(nextNumberAfter, nextNumberBefore, 'numbering stays gap-free after a rollback');
    assert.equal(dec((await t.prisma.stockLevel.findFirstOrThrow({ where: { productId: ctx.productId } })).quantity), 6, 'stock untouched');
  });
});

describe('chart of accounts PATCH', () => {
  it('does not flip isPostable back to true when renaming a header account', async () => {
    const created = await t.http.post('/api/accounting/accounts').set(accountant.auth).send({ code: `9${Math.floor(Math.random() * 8999 + 1000)}`, name: `Header ${uid()}`, type: 'EXPENSE', isPostable: false }).expect(201);
    assert.equal(created.body.isPostable, false);
    const patched = await t.http.patch(`/api/accounting/accounts/${created.body.id}`).set(accountant.auth).send({ name: `Renamed ${uid()}` }).expect(200);
    assert.equal(patched.body.isPostable, false, 'PATCH must only change what was sent');
  });
});

describe('payments', () => {
  let invoiceId: string;
  let total: number;

  it('applies partial then full payment; rejects overpayment; is idempotent by key', async () => {
    const draft = await newInvoice(accountant, [{ description: 'Pay me', quantity: 1, unitPrice: 300 }]);
    await t.http.post(`/api/invoices/${draft.id}/send`).set(accountant.auth).expect(200);
    invoiceId = draft.id;
    total = 300;

    const p1 = await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '100', method: 'BANK_TRANSFER', bankAccountId: ctx.bankId, idempotencyKey: `key-${uid()}-1` }).expect(201);
    assert.equal(p1.body.created, true);
    assert.equal(dec(p1.body.balanceDue), 200);
    const key = `key-${uid()}-2`;
    const p2 = await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '50', method: 'CASH', bankAccountId: ctx.bankId, idempotencyKey: key }).expect(201);
    const replay = await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '50', method: 'CASH', bankAccountId: ctx.bankId, idempotencyKey: key }).expect(201);
    assert.equal(replay.body.created, false);
    assert.equal(replay.body.paymentId, p2.body.paymentId);
    assert.equal(dec((await t.http.get(`/api/invoices/${invoiceId}`).set(owner.auth)).body.balanceDue), 150, 'replay did not charge twice');

    const over = await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '150.01', method: 'CASH', bankAccountId: ctx.bankId }).expect(422);
    assert.equal(over.body.code, 'OVERPAYMENT');
    const final = await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '150', method: 'CASH', bankAccountId: ctx.bankId }).expect(201);
    assert.equal(final.body.fullyPaid, true);
    const inv = (await t.http.get(`/api/invoices/${invoiceId}`).set(owner.auth)).body;
    assert.equal(inv.status, 'PAID');
    assert.equal(dec(inv.balanceDue), 0);
    assert.equal(dec(inv.amountPaid), total);
    await t.http.post(`/api/invoices/${invoiceId}/payments`).set(accountant.auth).send({ amount: '1', method: 'CASH', bankAccountId: ctx.bankId }).expect(409);
  });

  it('concurrent payments never exceed the balance (row lock)', async () => {
    const d = await newInvoice(accountant, [{ description: 'Concurrent', quantity: 1, unitPrice: 100 }]);
    await t.http.post(`/api/invoices/${d.id}/send`).set(accountant.auth).expect(200);
    const attempts = await Promise.all(Array.from({ length: 5 }, () => t.http.post(`/api/invoices/${d.id}/payments`).set(accountant.auth).send({ amount: '60', method: 'CASH', bankAccountId: ctx.bankId })));
    const ok = attempts.filter((r) => r.status === 201).length;
    assert.equal(ok, 1, 'only one 60.00 payment fits into a 100.00 balance');
    assert.equal(dec((await t.http.get(`/api/invoices/${d.id}`).set(owner.auth)).body.balanceDue), 40);
  });

  it('refund re-opens the balance and posts the opposite entry', async () => {
    const d = await newInvoice(accountant, [{ description: 'Refundable', quantity: 1, unitPrice: 80 }]);
    await t.http.post(`/api/invoices/${d.id}/send`).set(accountant.auth).expect(200);
    const pay = await t.http.post(`/api/invoices/${d.id}/payments`).set(accountant.auth).send({ amount: '80', method: 'BANK_TRANSFER', bankAccountId: ctx.bankId }).expect(201);
    await t.http.post(`/api/payments/${pay.body.paymentId}/refund`).set(sales.auth).send({ amount: '30' }).expect(403);
    await t.http.post(`/api/payments/${pay.body.paymentId}/refund`).set(accountant.auth).send({ amount: '30' }).expect(201);
    const inv = (await t.http.get(`/api/invoices/${d.id}`).set(owner.auth)).body;
    assert.equal(dec(inv.balanceDue), 30);
    assert.equal(inv.status, 'PARTIALLY_PAID');
    await t.http.post(`/api/payments/${pay.body.paymentId}/refund`).set(accountant.auth).send({ amount: '60' }).expect(422); // only 50 left refundable
  });

  it('control total: AR in the ledger equals the sum of open invoice balances', async () => {
    assert.equal((await ledgerAr()).toFixed(4), (await sumInvoiceBalances()).toFixed(4));
  });
});

describe('customers never see draft documents', () => {
  it('a CLIENT invoice list excludes drafts even though they belong to the same contact', async () => {
    const hub = await login(t, DEMO.hubClient);
    const link = await t.prisma.portalAccess.findFirstOrThrow({ where: { userId: hub.userId } });
    const draft = await t.prisma.invoice.create({ data: { organizationId: link.organizationId, number: `DRAFT-e2e-${uid()}`, contactId: link.contactId, status: 'DRAFT', issueDate: new Date(), dueDate: new Date(), currencyCode: 'USD' } });
    const res = await t.http.get('/api/client-hub/invoices?pageSize=100').set(hub.auth).expect(200);
    const items = (res.body.items ?? res.body) as { id: string; status: string }[];
    assert.ok(items.length > 0, 'the customer still sees their issued invoices');
    assert.ok(!items.some((i) => i.id === draft.id || i.status === 'DRAFT'), 'drafts are hidden from customers');
    await t.http.get(`/api/client-hub/invoices/${draft.id}`).set(hub.auth).expect(404);
    await t.prisma.invoice.delete({ where: { id: draft.id } });
  });
});

describe('void', () => {
  it('voids an unpaid invoice by reversal and returns stock; refuses once paid', async () => {
    const before = dec((await t.prisma.stockLevel.findFirstOrThrow({ where: { productId: ctx.productId } })).quantity);
    const d = await newInvoice(owner, [{ productId: ctx.productId, description: 'Widget', quantity: 2, unitPrice: 10 }]);
    await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    assert.equal(dec((await t.prisma.stockLevel.findFirstOrThrow({ where: { productId: ctx.productId } })).quantity), before - 2);
    await t.http.post(`/api/invoices/${d.id}/void`).set(sales.auth).send({ reason: 'customer cancelled' }).expect(403);
    const v = await t.http.post(`/api/invoices/${d.id}/void`).set(accountant.auth).send({ reason: 'customer cancelled' }).expect(200);
    assert.equal(v.body.status, 'VOID');
    assert.equal(dec((await t.prisma.stockLevel.findFirstOrThrow({ where: { productId: ctx.productId } })).quantity), before, 'stock returned');
    const reversal = await t.prisma.journalEntry.findFirst({ where: { organizationId: ctx.orgId, sourceType: 'REVERSAL', sourceId: (await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).journalEntryId! } });
    assert.ok(reversal, 'ledger corrected by reversing entry');
    await t.http.post(`/api/invoices/${d.id}/void`).set(accountant.auth).send({ reason: 'again please' }).expect(409);

    const paid = await newInvoice(owner, [{ description: 'Paid one', quantity: 1, unitPrice: 20 }]);
    await t.http.post(`/api/invoices/${paid.id}/send`).set(owner.auth).expect(200);
    await t.http.post(`/api/invoices/${paid.id}/payments`).set(owner.auth).send({ amount: '5', method: 'CASH', bankAccountId: ctx.bankId }).expect(201);
    const refuse = await t.http.post(`/api/invoices/${paid.id}/void`).set(accountant.auth).send({ reason: 'oops tried void' }).expect(409);
    assert.equal(refuse.body.code, 'INVOICE_HAS_PAYMENTS');
  });
});

describe('quotes and credit notes', () => {
  it('quote -> send -> public accept -> convert to invoice once', async () => {
    const q = await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, lines: [{ description: 'Proposal', quantity: 2, unitPrice: 75 }] }).expect(201);
    const sent = await t.http.post(`/api/quotes/${q.body.id}/send`).set(sales.auth).expect(200);
    assert.ok(sent.body.publicToken);
    await t.http.post(`/api/public/quotes/${sent.body.publicToken}/accept`).expect(200);
    const conv = await t.http.post(`/api/quotes/${q.body.id}/convert`).set(sales.auth).expect(201);
    assert.equal(conv.body.invoice.status, 'DRAFT');
    assert.equal(dec(conv.body.invoice.total), 150);
    await t.http.post(`/api/quotes/${q.body.id}/convert`).set(sales.auth).expect(409);
  });

  it('public quote page: view marks VIEWED, hides drafts and unknown tokens, decline is final', async () => {
    const q = await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, lines: [{ description: 'Scope of work', quantity: 1, unitPrice: 120 }] }).expect(201);
    const sent = await t.http.post(`/api/quotes/${q.body.id}/send`).set(sales.auth).expect(200);
    const token = sent.body.publicToken as string;

    const view = await t.http.get(`/api/public/quotes/${token}`).expect(200);
    assert.equal(view.body.quote.number, q.body.number);
    assert.equal(view.body.quote.status, 'VIEWED');
    assert.equal(view.body.open, true);
    assert.equal(dec(view.body.quote.total), 120);
    assert.equal(view.body.quote.lines.length, 1);
    assert.equal(view.body.organization.name.length > 0, true);
    assert.equal('contactId' in view.body.quote || 'id' in view.body.quote, false, 'internal ids are not exposed');
    assert.equal((await t.http.get(`/api/quotes/${q.body.id}`).set(sales.auth).expect(200)).body.status, 'VIEWED');

    await t.http.get(`/api/public/quotes/${'x'.repeat(40)}`).expect(404);

    await t.http.post(`/api/public/quotes/${token}/decline`).expect(200);
    await t.http.post(`/api/public/quotes/${token}/decline`).expect(200); // idempotent
    const after = await t.http.get(`/api/public/quotes/${token}`).expect(200);
    assert.equal(after.body.quote.status, 'DECLINED');
    assert.equal(after.body.open, false);
    await t.http.post(`/api/public/quotes/${token}/accept`).expect(409);

    // An accepted quote cannot be declined afterwards.
    const q2 = await t.http.post('/api/quotes').set(sales.auth).send({ contactId: ctx.contactId, lines: [{ description: 'Other', quantity: 1, unitPrice: 10 }] }).expect(201);
    const sent2 = await t.http.post(`/api/quotes/${q2.body.id}/send`).set(sales.auth).expect(200);
    await t.http.post(`/api/public/quotes/${sent2.body.publicToken}/accept`).expect(200);
    await t.http.post(`/api/public/quotes/${sent2.body.publicToken}/decline`).expect(409);
  });

  it('credit note posts to the ledger and is applied against an invoice', async () => {
    const d = await newInvoice(accountant, [{ description: 'Returnable', quantity: 1, unitPrice: 200 }]);
    await t.http.post(`/api/invoices/${d.id}/send`).set(accountant.auth).expect(200);
    const cn = await t.http.post('/api/credit-notes').set(accountant.auth).send({ contactId: ctx.contactId, invoiceId: d.id, reason: 'Goods returned', lines: [{ description: 'Return', quantity: 1, unitPrice: 50 }] }).expect(201);
    await t.http.post(`/api/credit-notes/${cn.body.id}/apply`).set(accountant.auth).send({ invoiceId: d.id, amount: '10' }).expect(409); // not issued yet
    await t.http.post(`/api/credit-notes/${cn.body.id}/issue`).set(accountant.auth).expect(200);
    const applied = await t.http.post(`/api/credit-notes/${cn.body.id}/apply`).set(accountant.auth).send({ invoiceId: d.id, amount: '50' }).expect(200);
    assert.equal(dec(applied.body.invoiceBalance), 150);
    assert.equal(dec(applied.body.creditBalance), 0);
    assert.equal((await ledgerAr()).toFixed(4), (await sumInvoiceBalances()).toFixed(4), 'AR still reconciles');
  });
});

describe('public pay link', () => {
  let token: string;
  let invoiceId: string;

  before(async () => {
    const d = await newInvoice(owner, [{ description: 'Public pay', quantity: 1, unitPrice: 120 }]);
    invoiceId = d.id;
    const sent = await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    token = sent.body.payUrl.split('/pay/')[1];
  });

  it('shows the invoice without login, logs the view, never leaks internal ids', async () => {
    const res = await t.http.get(`/api/public/pay/${token}`).expect(200);
    assert.equal(dec(res.body.invoice.total), 120);
    assert.equal(res.body.payable, true);
    assert.ok(res.body.methods.some((m: { provider: string }) => m.provider === 'BANK_TRANSFER'));
    assert.ok(!JSON.stringify(res.body).includes(ctx.orgId), 'organization id must not be exposed');
    assert.equal(await t.prisma.invoiceAccessLog.count({ where: { invoiceId, action: 'VIEWED' } }), 1);
  });

  it('unknown or malformed tokens answer 404/400, never reveal existence', async () => {
    await t.http.get(`/api/public/pay/${'x'.repeat(43)}`).expect(404);
    await t.http.get('/api/public/pay/short').expect(400);
  });

  it('downloads a real PDF', async () => {
    const res = await t.http.get(`/api/public/pay/${token}/pdf`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    assert.match(res.headers['content-type'] ?? '', /application\/pdf/);
    assert.equal((res.body as Buffer).subarray(0, 4).toString(), '%PDF');
  });

  it('manual gateway: instructions, idempotent re-click, staff confirmation posts the payment exactly once', async () => {
    const methods = (await t.http.get(`/api/public/pay/${token}`).expect(200)).body.methods as { id: string; provider: string }[];
    const bank = methods.find((m) => m.provider === 'BANK_TRANSFER')!;
    const start = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(200);
    assert.equal(start.body.status, 'PENDING_MANUAL');
    assert.equal(start.body.instructions.reference.startsWith('INV-'), true);
    const again = await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(200);
    assert.equal(again.body.transactionId, start.body.transactionId, 'same pending transaction');

    await t.http.post(`/api/gateways/transactions/${start.body.transactionId}/confirm`).set(staff.auth).send({}).expect(403);
    const c1 = await t.http.post(`/api/gateways/transactions/${start.body.transactionId}/confirm`).set(accountant.auth).send({}).expect(200);
    const c2 = await t.http.post(`/api/gateways/transactions/${start.body.transactionId}/confirm`).set(accountant.auth).send({}).expect(200);
    assert.equal(c1.body.created, true);
    assert.equal(c2.body.created, false);
    assert.equal(c2.body.paymentId, c1.body.paymentId);
    assert.equal(await t.prisma.payment.count({ where: { organizationId: ctx.orgId, idempotencyKey: `gw:${start.body.transactionId}` } }), 1);
    const inv = (await t.http.get(`/api/invoices/${invoiceId}`).set(owner.auth)).body;
    assert.equal(inv.status, 'PAID');
    const after = await t.http.get(`/api/public/pay/${token}`).expect(200);
    assert.equal(after.body.payable, false);
    await t.http.post(`/api/public/pay/${token}/pay`).send({ configId: bank.id }).expect(409);
  });

  it('a voided invoice link stops working', async () => {
    const d = await newInvoice(owner, [{ description: 'To void', quantity: 1, unitPrice: 10 }]);
    const sent = await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    const tk = sent.body.payUrl.split('/pay/')[1];
    await t.http.post(`/api/invoices/${d.id}/void`).set(accountant.auth).send({ reason: 'voided for test' }).expect(200);
    await t.http.get(`/api/public/pay/${tk}`).expect(404);
  });
});

describe('gateway webhooks (Stripe-style signed events)', () => {
  const secret = 'whsec_test_secret_for_e2e';
  let configId: string;
  let invoiceId: string;
  let txId: string;
  const sessionId = `cs_test_${uid()}`;

  before(async () => {
    const cfg = await t.http.post('/api/gateways').set(owner.auth).send({ provider: 'STRIPE', displayName: `Stripe ${uid()}`, mode: 'TEST', isActive: true, credentials: { secretKey: 'sk_test_x', webhookSecret: secret }, supportedCurrencies: ['USD'] }).expect(201);
    configId = cfg.body.id;
    assert.equal(cfg.body.credentialsCiphertext, undefined, 'secrets are never returned');
    assert.equal(cfg.body.hasCredentials, true);
    const d = await newInvoice(owner, [{ description: 'Stripe invoice', quantity: 1, unitPrice: 250 }]);
    invoiceId = d.id;
    await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    // Simulate "charge created at Stripe" without network: the transaction a real createCharge would have stored.
    const tx = await t.prisma.gatewayTransaction.create({ data: { organizationId: ctx.orgId, gatewayConfigId: configId, provider: 'STRIPE', type: 'CHARGE', status: 'PENDING', externalId: sessionId, amount: '250', currencyCode: 'USD', idempotencyKey: `e2e:${uid()}`, request: { invoiceId: d.id } } });
    txId = tx.id;
  });
  after(async () => {
    await t.prisma.paymentGatewayConfig.update({ where: { id: configId }, data: { isActive: false } });
  });

  const event = (id: string, type = 'checkout.session.completed', amountTotal = 25000, status = 'paid') => JSON.stringify({ id, type, data: { object: { id: sessionId, payment_status: status, amount_total: amountTotal, currency: 'usd', metadata: { gatewayTransactionId: txId } } } });
  const post = (body: string, sig: string) => t.http.post(`/api/webhooks/gateways/STRIPE/${configId}`).set('Content-Type', 'application/json').set('Stripe-Signature', sig).send(body);

  it('rejects forged signatures and stale timestamps without touching money', async () => {
    const body = event(`evt_${uid()}`);
    await post(body, stripeSig('wrong-secret', body)).expect(400);
    await post(body, stripeSig(secret, body, Math.floor(Date.now() / 1000) - 3600)).expect(400);
    await post(body, 'garbage').expect(400);
    assert.equal(await t.prisma.payment.count({ where: { organizationId: ctx.orgId, idempotencyKey: `gw:${txId}` } }), 0);
  });

  it('rejects an amount that does not match what we asked the provider to collect', async () => {
    const body = event(`evt_${uid()}`, 'checkout.session.completed', 100);
    await post(body, stripeSig(secret, body)).expect(409);
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status, 'SENT');
  });

  it('settles on a valid event, and duplicate or concurrent deliveries are idempotent', async () => {
    const id = `evt_${uid()}`;
    const body = event(id);
    const sig = stripeSig(secret, body);
    const results = await Promise.all([post(body, sig), post(body, sig), post(body, sig)]);
    assert.ok(results.every((r) => r.status === 200));
    assert.equal(await t.prisma.payment.count({ where: { organizationId: ctx.orgId, idempotencyKey: `gw:${txId}` } }), 1, 'exactly one payment from three deliveries');
    assert.equal(await t.prisma.gatewayWebhookEvent.count({ where: { provider: 'STRIPE', externalEventId: id } }), 1, 'one inbox row');
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    assert.equal(inv.status, 'PAID');
    assert.equal(dec(inv.amountPaid), 250);
    // A different event id for the same session (Stripe retries sometimes re-send) still cannot pay twice.
    const body2 = event(`evt_${uid()}`);
    await post(body2, stripeSig(secret, body2)).expect(200);
    assert.equal(await t.prisma.payment.count({ where: { organizationId: ctx.orgId, idempotencyKey: `gw:${txId}` } }), 1);
    assert.equal(dec((await t.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).amountPaid), 250);
  });

  it('ignores events for transactions we never created', async () => {
    const body = JSON.stringify({ id: `evt_${uid()}`, type: 'checkout.session.completed', data: { object: { id: 'cs_unknown', payment_status: 'paid', amount_total: 1, currency: 'usd', metadata: {} } } });
    const res = await post(body, stripeSig(secret, body)).expect(200);
    assert.equal(res.body.status, 'ignored');
  });
});

describe('background jobs', () => {
  it('recurring invoices generate exactly once per period and advance the schedule', async () => {
    const { RecurringService } = await import('../src/invoicing/recurring.service.js');
    const svc = t.app.get(RecurringService);
    const start = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const rec = await t.http.post('/api/recurring-invoices').set(accountant.auth).send({ name: `Retainer ${uid()}`, contactId: ctx.contactId, frequency: 'MONTHLY', startDate: start, autoSend: true, daysUntilDue: 7, lines: [{ description: 'Monthly retainer', quantity: 1, unitPrice: 500 }] }).expect(201);
    const r1 = await svc.runDue(new Date());
    assert.ok(r1.generated >= 1);
    const r2 = await svc.runDue(new Date());
    const made = await t.prisma.invoice.findMany({ where: { organizationId: ctx.orgId, recurringInvoiceId: rec.body.id } });
    assert.equal(made.length, 1, 'second run generated nothing for the same period');
    assert.equal(made[0]!.status, 'SENT');
    assert.equal(r2.generated, 0);
    const after = await t.prisma.recurringInvoice.findUniqueOrThrow({ where: { id: rec.body.id } });
    assert.equal(after.occurrenceCount, 1);
    assert.ok(after.nextRunDate > new Date());
  });

  it('marks overdue and sends each reminder once', async () => {
    const { DunningService } = await import('../src/invoicing/recurring.service.js');
    const dunning = t.app.get(DunningService);
    const d = await newInvoice(owner, [{ description: 'Late payer', quantity: 1, unitPrice: 90 }], { issueDate: '2026-01-01', dueDate: '2026-01-15' });
    await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    assert.ok((await dunning.markOverdue(new Date())) >= 1);
    assert.equal((await t.prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).status, 'OVERDUE');
    const first = await dunning.sendReminders(new Date());
    assert.ok(first.sent >= 1);
    const logs1 = await t.prisma.paymentReminderLog.count({ where: { invoiceId: d.id } });
    assert.ok(logs1 >= 1);
    await dunning.sendReminders(new Date());
    assert.equal(await t.prisma.paymentReminderLog.count({ where: { invoiceId: d.id } }), logs1, 're-running the job never repeats a reminder');
  });

  it('renders and stores a PDF, and delivers queued email (log-only transport)', async () => {
    const { WorkerProcessors } = await import('../src/workers/processors.js');
    const procs = t.app.get(WorkerProcessors);
    const d = await newInvoice(owner, [{ description: 'PDF me', quantity: 1, unitPrice: 33 }]);
    await t.http.post(`/api/invoices/${d.id}/send`).set(owner.auth).expect(200);
    const res = await procs.pdfInvoice({ data: { organizationId: ctx.orgId, invoiceId: d.id }, id: 'j1', attemptsMade: 0 } as never);
    const asset = await t.prisma.fileAsset.findUniqueOrThrow({ where: { id: res.fileAssetId } });
    assert.equal(asset.mimeType, 'application/pdf');
    assert.ok(Number(asset.sizeBytes) > 1000);
    const log = await t.prisma.emailLog.findFirstOrThrow({ where: { organizationId: ctx.orgId, entityType: 'Invoice', entityId: d.id }, orderBy: { queuedAt: 'desc' } });
    assert.equal(log.status, 'QUEUED');
    await procs.mailSend({ data: { emailLogId: log.id, to: log.toEmail, subject: log.subject, text: 'hi' }, id: 'j2', attemptsMade: 0 } as never);
    assert.equal((await t.prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } })).status, 'SENT');
    assert.ok(await t.prisma.jobLog.findFirst({ where: { queue: 'pdf', status: 'COMPLETED', organizationId: ctx.orgId } }), 'job is logged');
  });
});

describe('outgoing webhooks', () => {
  it('signs deliveries, retries failures with backoff state, and de-duplicates by event id', async () => {
    const http = await import('node:http');
    const received: { headers: import('node:http').IncomingHttpHeaders; body: string }[] = [];
    let respondWith = 500;
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => { received.push({ headers: req.headers, body: Buffer.concat(chunks).toString() }); res.statusCode = respondWith; res.end('ok'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const { CryptoService } = await import('../src/common/crypto.service.js');
      const { WebhookDispatcher } = await import('../src/webhooks/dispatcher.service.js');
      const { WebhookDeliveryProcessor } = await import('../src/webhooks/delivery.processor.js');
      const crypto = t.app.get(CryptoService);
      const secret = 'whsec_e2e_secret';
      const ep = await t.prisma.webhookEndpoint.create({ data: { organizationId: ctx.orgId, url: `http://127.0.0.1:${port}/hook`, secretCiphertext: crypto.encrypt(secret), events: ['invoice.paid'], isActive: true } });
      const dispatcher = t.app.get(WebhookDispatcher);
      const processor = t.app.get(WebhookDeliveryProcessor);
      const eventId = `evt-${uid()}`;
      await dispatcher.emit(ctx.orgId, 'invoice.paid', { invoiceId: 'x' }, eventId);
      await dispatcher.emit(ctx.orgId, 'invoice.paid', { invoiceId: 'x' }, eventId);
      assert.equal(await t.prisma.webhookDelivery.count({ where: { endpointId: ep.id, eventId } }), 1, 'same event id is not queued twice for an endpoint');
      await dispatcher.emit(ctx.orgId, 'invoice.voided', {}, `evt-void-${uid()}`);
      assert.equal(await t.prisma.webhookDelivery.count({ where: { endpointId: ep.id } }), 1, 'not subscribed to invoice.voided');
      const delivery = await t.prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId: ep.id, eventId } });

      await assert.rejects(processor.deliver({ data: { deliveryId: delivery.id }, attemptsMade: 0 }), /webhook delivery failed/);
      assert.equal((await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status, 'FAILED');
      respondWith = 200;
      await processor.deliver({ data: { deliveryId: delivery.id }, attemptsMade: 1 });
      const done = await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
      assert.equal(done.status, 'SUCCESS');
      assert.equal(done.attempts, 2);

      const last = received.at(-1)!;
      const [tPart, v1Part] = (last.headers['x-670biz-signature'] as string).split(',');
      const ts = tPart!.slice(2);
      assert.equal(v1Part!.slice(3), createHmac('sha256', secret).update(`${ts}.${last.body}`).digest('hex'), 'receiver can verify the HMAC');
      assert.equal(last.headers['x-670biz-event-id'], eventId);
      await processor.deliver({ data: { deliveryId: delivery.id }, attemptsMade: 0 });
      assert.equal(received.length, 2, 'a delivered event is never re-sent');
    } finally {
      server.close();
      await t.prisma.webhookEndpoint.updateMany({ where: { organizationId: ctx.orgId, url: { startsWith: 'http://127.0.0.1:' } }, data: { isActive: false } });
    }
  });
});
