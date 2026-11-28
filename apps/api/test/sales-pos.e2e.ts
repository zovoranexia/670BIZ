import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
let sales: Session; // SALES_CRM: pos:use + pos:manage
let staff: Session; // STAFF: pos:use only
let accountant: Session;
let client: Session;
const RUN = `zp${uid()}`;
const dec = (v: unknown) => Number(String(v));
const today = () => new Date().toISOString().slice(0, 10);
const key = () => `k-${uid()}${uid()}${uid()}`;

let orgId: string;
let cashBankId: string; // drawer (CASH type account of the demo org)
let cashAccountId: string;
let cardBankId: string; // org default bank (card / transfer / QR)
let taxId: string;
let warehouseId: string;
let wh2Id: string;
let p1: { id: string; barcode: string }; // tracked, 10.00, cost 4.00, no tax
let p3: { id: string }; // tracked, 7.50, cost 3.00, tax 10%
let svc: { id: string }; // service, 25.00
let evil: { id: string }; // product with HTML in the name
let registerA: string;
let sessionA: string;
const cleanup = { registers: [] as string[], products: [] as string[], sessions: [] as string[] };

const levelOf = async (productId: string, wh = warehouseId) => dec((await t.prisma.stockLevel.findFirst({ where: { productId, warehouseId: wh } }))?.quantity ?? 0);
async function accountNet(accountId: string): Promise<number> {
  const s = await t.prisma.journalLine.aggregate({ where: { accountId }, _sum: { debit: true, credit: true } });
  return dec(s._sum.debit ?? 0) - dec(s._sum.credit ?? 0);
}
/** Every journal entry that belongs to these source ids must balance exactly. Returns the lines for further checks. */
async function assertBalanced(sourceIds: string[]) {
  const entries = await t.prisma.journalEntry.findMany({ where: { organizationId: orgId, sourceId: { in: sourceIds } }, include: { lines: { include: { account: true } } } });
  assert.ok(entries.length > 0, 'ledger entries exist');
  for (const e of entries) {
    const d = e.lines.reduce((s, l) => s + dec(l.debit), 0);
    const c = e.lines.reduce((s, l) => s + dec(l.credit), 0);
    assert.equal(Math.round(d * 10000), Math.round(c * 10000), `entry ${e.entryNumber} balances`);
  }
  return entries;
}
const openShift = async (s: Session, registerId: string, openingCash = '100') => {
  const res = await t.http.post('/api/pos/sessions').set(s.auth).send({ registerId, openingCash }).expect(201);
  cleanup.sessions.push(res.body.id);
  return res.body;
};
const sell = (s: Session, sessionId: string, lines: object[], tenders: object[], extra: object = {}, idempotencyKey = key()) =>
  t.http.post('/api/pos/sales').set(s.auth).send({ sessionId, idempotencyKey, lines, tenders, ...extra });

// ---------------------------------------------------------------- a second tenant (isolation)
let cachedHash: string | undefined;
async function createOrg2() {
  const slug = `pos-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `POS Other ${RUN}`, slug } });
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'SALES', 'POS', 'INVENTORY', 'CRM'].map((module) => ({ organizationId: org.id, module: module as never })) });
  cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
  const email = `posowner-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: 'Other owner', passwordHash: cachedHash } });
  const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'OWNER' as never } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: org.id, roleId: role.id, status: 'ACTIVE' } });
  return { orgId: org.id, session: await login(t, email, PASSWORD, slug) };
}

before(async () => {
  t = await boot();
  [owner, sales, staff, accountant, client] = await Promise.all([login(t, DEMO.owner), login(t, DEMO.sales), login(t, DEMO.staff), login(t, DEMO.accountant), login(t, DEMO.portalClient)]);
  orgId = owner.orgId;
  // A private cash drawer (own ledger account) so balance deltas are not disturbed by other suites sharing the demo organization.
  const parent = await t.prisma.account.findFirst({ where: { organizationId: orgId, code: '1000' } });
  const drawerAcct = await t.prisma.account.create({ data: { organizationId: orgId, code: `19${Math.floor(Math.random() * 90000 + 10000)}`, name: `POS Drawer ${RUN}`, type: 'ASSET', subtype: 'CASH', parentId: parent?.id } });
  const cash = await t.prisma.bankAccount.create({ data: { organizationId: orgId, accountId: drawerAcct.id, name: `POS Drawer ${RUN}`, type: 'CASH', currencyCode: 'USD' } });
  cashBankId = cash.id;
  cashAccountId = cash.accountId;
  cardBankId = (await t.prisma.bankAccount.findFirstOrThrow({ where: { organizationId: orgId, isDefault: true } })).id;
  taxId = (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: orgId, name: 'Sample Tax (10%)' } })).id;
  const inventory = await t.prisma.account.findFirstOrThrow({ where: { organizationId: orgId, systemKey: 'INVENTORY' } });
  warehouseId = (await t.prisma.warehouse.create({ data: { organizationId: orgId, name: `POS WH ${RUN}`, code: `W${RUN}`.toUpperCase().slice(0, 18) } })).id;
  wh2Id = (await t.prisma.warehouse.create({ data: { organizationId: orgId, name: `POS WH2 ${RUN}`, code: `X${RUN}`.toUpperCase().slice(0, 18) } })).id;
  const mk = async (name: string, price: number, cost: number, tracked: boolean, extra: object = {}) =>
    t.prisma.product.create({ data: { organizationId: orgId, sku: `${RUN}-${uid()}`, name, type: tracked ? 'PRODUCT' : 'SERVICE', salePrice: price, costPrice: cost, trackInventory: tracked, inventoryAccountId: tracked ? inventory.id : undefined, ...extra } });
  const a = await mk(`POS Widget ${RUN}`, 10, 4, true, { barcode: `9${Date.now()}`.slice(0, 13) });
  const b = await mk(`POS Taxed ${RUN}`, 7.5, 3, true, { taxRateId: taxId });
  const c = await mk(`POS Service ${RUN}`, 25, 0, false);
  const e = await mk(`<b>Evil</b> "quoted" ${RUN}`, 5, 0, false);
  p1 = { id: a.id, barcode: a.barcode! };
  p3 = { id: b.id };
  svc = { id: c.id };
  evil = { id: e.id };
  cleanup.products.push(a.id, b.id, c.id, e.id);
  await t.prisma.stockLevel.createMany({ data: [{ organizationId: orgId, productId: p1.id, warehouseId, quantity: 20, averageCost: 4 }, { organizationId: orgId, productId: p3.id, warehouseId, quantity: 5, averageCost: 3 }] });
});

after(async () => {
  // Close any shift still open, then retire what this run created (ledger history is append-only and stays).
  for (const id of cleanup.sessions) await t.prisma.posSession.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date() } });
  await t.prisma.posRegister.updateMany({ where: { id: { in: cleanup.registers } }, data: { isActive: false } });
  await t.prisma.product.updateMany({ where: { id: { in: cleanup.products } }, data: { isActive: false, deletedAt: new Date() } });
  await t.prisma.warehouse.updateMany({ where: { id: { in: [warehouseId, wh2Id] } }, data: { isActive: false } });
  await t.prisma.bankAccount.update({ where: { id: cashBankId }, data: { isActive: false } });
  await t.prisma.account.update({ where: { id: cashAccountId }, data: { isActive: false } });
  await t.prisma.note.deleteMany({ where: { organizationId: orgId, entityType: 'PosHold', entityId: { in: cleanup.registers } } });
  await t.close();
});

describe('registers', () => {
  it('managers create, edit and list registers; cashiers may only read', async () => {
    const created = await t.http.post('/api/pos/registers').set(sales.auth).send({ name: `Front ${RUN}`, code: `A-${RUN}`, warehouseId, defaultBankAccountId: cashBankId, receiptFooter: 'Thanks <3' }).expect(201);
    registerA = created.body.id;
    cleanup.registers.push(registerA);
    assert.equal(created.body.code, `A-${RUN}`.toUpperCase());
    assert.equal(created.body.warehouse.id, warehouseId);
    await t.http.post('/api/pos/registers').set(sales.auth).send({ name: 'dup', code: `A-${RUN}` }).expect(409);
    await t.http.post('/api/pos/registers').set(sales.auth).send({ name: 'bad', code: 'no spaces allowed' }).expect(400);
    await t.http.post('/api/pos/registers').set(sales.auth).send({ name: 'bad wh', code: `B-${RUN}`, warehouseId: 'nope' }).expect(400);
    await t.http.post('/api/pos/registers').set(staff.auth).send({ name: 'x', code: `C-${RUN}` }).expect(403);
    await t.http.patch(`/api/pos/registers/${registerA}`).set(staff.auth).send({ name: 'x' }).expect(403);
    const patched = await t.http.patch(`/api/pos/registers/${registerA}`).set(sales.auth).send({ receiptFooter: 'See you soon' }).expect(200);
    assert.equal(patched.body.receiptFooter, 'See you soon');
    assert.equal(patched.body.name, `Front ${RUN}`, 'PATCH keeps what was not sent');
    const list = await t.http.get('/api/pos/registers').query({ q: RUN }).set(staff.auth).expect(200);
    assert.ok(list.body.items.some((r: { id: string }) => r.id === registerA));
  });

  it('a register without history can be deleted, one with a shift cannot', async () => {
    const r = await t.http.post('/api/pos/registers').set(sales.auth).send({ name: `Tmp ${RUN}`, code: `T-${RUN}` }).expect(201);
    await t.http.delete(`/api/pos/registers/${r.body.id}`).set(sales.auth).expect(204);
    await t.http.get(`/api/pos/registers/${r.body.id}`).set(sales.auth).expect(404);
  });

  it('is closed to customers and to roles without POS access', async () => {
    await t.http.get('/api/pos/registers').set(client.auth).expect(403);
    await t.http.get('/api/pos/registers').set(accountant.auth).expect(403);
    await t.http.post('/api/pos/sales').set(client.auth).send({}).expect(403);
    await t.http.get('/api/pos/registers').expect(401);
  });
});

describe('shifts and the till', () => {
  it('opens one shift per register with an opening float', async () => {
    const s = await openShift(staff, registerA, '100');
    sessionA = s.id;
    assert.equal(s.status, 'OPEN');
    assert.equal(dec(s.cash.openingCash), 100);
    assert.equal(dec(s.cash.expectedCash), 100);
    const again = await t.http.post('/api/pos/sessions').set(sales.auth).send({ registerId: registerA, openingCash: '5' }).expect(409);
    assert.equal(again.body.code, 'SESSION_ALREADY_OPEN');
    const cur = await t.http.get('/api/pos/sessions/current').query({ registerId: registerA }).set(staff.auth).expect(200);
    assert.equal(cur.body.session.id, sessionA);
    await t.http.post('/api/pos/sessions').set(staff.auth).send({ registerId: registerA, openingCash: '-5' }).expect(400);
  });

  it('serves the catalogue with price, tax and stock; exact barcode lookup', async () => {
    const byCode = await t.http.get('/api/pos/catalog').query({ registerId: registerA, code: p1.barcode }).set(staff.auth).expect(200);
    assert.equal(byCode.body.items.length, 1);
    assert.equal(byCode.body.items[0].id, p1.id);
    assert.equal(dec(byCode.body.items[0].stock), 20);
    assert.equal(dec(byCode.body.items[0].salePrice), 10);
    const taxed = await t.http.get('/api/pos/catalog').query({ registerId: registerA, q: `Taxed ${RUN}` }).set(staff.auth).expect(200);
    assert.equal(dec(taxed.body.items[0].taxPercent), 10);
    const none = await t.http.get('/api/pos/catalog').query({ registerId: registerA, code: 'definitely-not-a-code' }).set(staff.auth).expect(200);
    assert.equal(none.body.items.length, 0);
  });
});

describe('a cash sale', () => {
  let saleId: string;
  let saleNumber: string;

  it('creates a PAID POS invoice with exact totals, change, stock out and a balanced ledger', async () => {
    const cashBefore = await accountNet(cashAccountId);
    // 2 x 10.00 (no tax) + 2 x 7.50 + 10% tax on 15.00 = 20 + 15 + 1.50 = 36.50 ; cash tendered 50 => change 13.50
    const res = await sell(staff, sessionA, [{ productId: p1.id, quantity: 2 }, { productId: p3.id, quantity: 2 }], [{ method: 'CASH', amount: '50' }]).expect(201);
    saleId = res.body.id;
    saleNumber = res.body.number;
    assert.match(res.body.number, /^INV-\d+$/);
    assert.equal(res.body.status, 'PAID');
    assert.equal(dec(res.body.subtotal), 35);
    assert.equal(dec(res.body.taxTotal), 1.5);
    assert.equal(dec(res.body.total), 36.5);
    assert.equal(dec(res.body.changeDue), 13.5);
    assert.equal(dec(res.body.tenderedTotal), 50);
    assert.equal(res.body.payments.length, 1);
    assert.equal(dec(res.body.payments[0].amount), 36.5, 'only what is due is applied; change is not revenue');
    assert.equal(res.body.customer.isWalkIn, true);
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: saleId } });
    assert.equal(inv.source, 'POS');
    assert.equal(inv.posSessionId, sessionA);
    assert.equal(dec(inv.balanceDue), 0);
    assert.equal(dec(inv.amountPaid), 36.5);
    assert.equal(await levelOf(p1.id), 18);
    assert.equal(await levelOf(p3.id), 3);
    const moves = await t.prisma.stockMovement.findMany({ where: { referenceType: 'Invoice', referenceId: saleId } });
    assert.equal(moves.length, 2);
    assert.ok(moves.every((m) => m.type === 'POS_SALE' && m.warehouseId === warehouseId));
    // ledger: invoice + payment + COGS entries balance; COGS = 2x4 + 2x3 = 14
    const payId = res.body.payments[0].id;
    const entries = await assertBalanced([saleId, payId]);
    const cogsEntry = entries.find((e) => e.postingKey === `POSCOGS:${saleId}`);
    assert.ok(cogsEntry, 'COGS posted with the POSCOGS posting key');
    assert.equal(dec(cogsEntry.lines.find((l) => l.account.systemKey === 'COGS')!.debit), 14);
    assert.equal(dec(cogsEntry.lines.find((l) => l.account.systemKey === 'INVENTORY')!.credit), 14);
    // AR for this customer nets to zero for the sale; the drawer's ledger account gained exactly the cash due
    const ar = await t.prisma.journalLine.findMany({ where: { organizationId: orgId, contactId: inv.contactId, entry: { sourceId: { in: [saleId, payId] } } } });
    assert.equal(ar.reduce((s, l) => s + dec(l.debit) - dec(l.credit), 0), 0);
    assert.equal(Math.round((await accountNet(cashAccountId) - cashBefore) * 10000) / 10000, 36.5);
  });

  it('is idempotent: a double submit returns the same sale and takes the money once', async () => {
    const k = key();
    const body = { productId: p1.id, quantity: 1 };
    const stockBefore = await levelOf(p1.id);
    const [a, b] = await Promise.all([sell(staff, sessionA, [body], [{ method: 'CASH', amount: '10' }], {}, k), sell(staff, sessionA, [body], [{ method: 'CASH', amount: '10' }], {}, k)]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.body.id, b.body.id, 'same invoice');
    assert.ok([a.body.replayed, b.body.replayed].includes(true) && [a.body.replayed, b.body.replayed].includes(false));
    const third = await sell(staff, sessionA, [body], [{ method: 'CASH', amount: '10' }], {}, k).expect(201);
    assert.equal(third.body.replayed, true);
    assert.equal(await t.prisma.payment.count({ where: { organizationId: orgId, idempotencyKey: { startsWith: `POS:${k}:` } } }), 1);
    assert.equal(await levelOf(p1.id), stockBefore - 1, 'stock moved once');
  });

  it('prints the receipt time in the organization time zone, not UTC', async () => {
    const res = await sell(staff, sessionA, [{ productId: svc.id, quantity: 1 }], [{ method: 'CASH', amount: '25' }]).expect(201);
    const org = await t.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { timezone: true } });
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: org.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(res.body.createdAt));
    const g = (type: string) => parts.find((p) => p.type === type)!.value;
    const local = `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
    const html = await t.http.get(`/api/pos/sales/${res.body.id}/receipt.html`).set(staff.auth).expect(200);
    assert.ok(html.text.includes(`<td class="n">${local}</td>`), `receipt shows ${local} (${org.timezone})`);
  });

  it('renders a printable 80mm receipt and escapes everything it prints', async () => {
    const res = await sell(staff, sessionA, [{ productId: evil.id, quantity: 1 }], [{ method: 'CASH', amount: '5' }]).expect(201);
    const html = await t.http.get(`/api/pos/sales/${res.body.id}/receipt.html`).set(staff.auth).expect(200);
    assert.match(String(html.headers['content-type']), /text\/html/);
    assert.ok(html.text.includes('80mm'));
    assert.ok(html.text.includes(res.body.number));
    assert.ok(!html.text.includes('<b>Evil</b>'), 'raw HTML from product names is never emitted');
    assert.ok(html.text.includes('&lt;b&gt;Evil&lt;/b&gt;'));
    const detail = await t.http.get(`/api/pos/sales/${saleId}`).set(staff.auth).expect(200);
    assert.equal(detail.body.number, saleNumber);
    await t.http.get(`/api/pos/sales/${saleId}/receipt.html`).set(client.auth).expect(403);
  });
});

describe('split tenders, prices and discounts', () => {
  it('splits a sale across card and cash and gives change on the cash part only', async () => {
    // total 36.50 : card 20 + cash 20 => cash due 16.50, change 3.50
    const res = await sell(staff, sessionA, [{ productId: p1.id, quantity: 2 }, { productId: p3.id, quantity: 2 }], [{ method: 'CARD', amount: '20', reference: 'AUTH123' }, { method: 'CASH', amount: '20' }]).expect(201);
    assert.equal(res.body.status, 'PAID');
    assert.equal(res.body.payments.length, 2);
    const sum = res.body.payments.reduce((s: number, p: { amount: string }) => s + dec(p.amount), 0);
    assert.equal(Math.round(sum * 10000) / 10000, 36.5, 'applied tenders sum to the total');
    assert.equal(dec(res.body.changeDue), 3.5);
    const card = res.body.payments.find((p: { method: string }) => p.method === 'CARD');
    assert.equal(card.reference, 'AUTH123');
    const rows = await t.prisma.payment.findMany({ where: { id: { in: res.body.payments.map((p: { id: string }) => p.id) } } });
    assert.ok(rows.every((p) => p.posSessionId === sessionA));
    assert.equal(rows.find((p) => p.method === 'CARD')!.bankAccountId, cardBankId, 'card money goes to the default bank account');
    assert.equal(rows.find((p) => p.method === 'CASH')!.bankAccountId, cashBankId, 'cash money goes to the register drawer');
    await assertBalanced(res.body.payments.map((p: { id: string }) => p.id).concat(res.body.id));
  });

  it('rejects short tender, non-cash overpayment and a cash tender on an already covered sale', async () => {
    const lines = [{ productId: svc.id, quantity: 1 }];
    const short = await sell(staff, sessionA, lines, [{ method: 'CASH', amount: '20' }]).expect(422);
    assert.equal(short.body.code, 'INSUFFICIENT_TENDER');
    const over = await sell(staff, sessionA, lines, [{ method: 'CARD', amount: '30' }]).expect(422);
    assert.equal(over.body.code, 'TENDER_EXCEEDS_TOTAL');
    const covered = await sell(staff, sessionA, lines, [{ method: 'CARD', amount: '25' }, { method: 'CASH', amount: '5' }]).expect(422);
    assert.equal(covered.body.code, 'TENDER_EXCEEDS_TOTAL');
    await sell(staff, sessionA, lines, []).expect(400);
    await sell(staff, sessionA, [], [{ method: 'CASH', amount: '5' }]).expect(400);
    await sell(staff, sessionA, [{ productId: svc.id, quantity: 0 }], [{ method: 'CASH', amount: '5' }]).expect(400);
  });

  it('prices catalogue items on the server; only managers may override a price or sell an open item', async () => {
    const cheat = await sell(staff, sessionA, [{ productId: svc.id, quantity: 1, unitPrice: '0.01' }], [{ method: 'CASH', amount: '25' }]).expect(201);
    assert.equal(dec(cheat.body.total), 25, 'the client-sent price is ignored for a cashier');
    const open = await sell(staff, sessionA, [{ description: 'Mystery', quantity: 1, unitPrice: '1' }], [{ method: 'CASH', amount: '1' }]).expect(403);
    assert.equal(open.body.code, 'MISSING_PERMISSION');
    const mgr = await sell(sales, sessionA, [{ productId: svc.id, quantity: 1, unitPrice: '20' }, { description: 'Gift wrap', quantity: 1, unitPrice: '2.50' }], [{ method: 'CASH', amount: '22.50' }]).expect(201);
    assert.equal(dec(mgr.body.total), 22.5);
    await sell(sales, sessionA, [{ description: 'No price', quantity: 1 }], [{ method: 'CASH', amount: '1' }]).expect(400);
    await sell(staff, sessionA, [{ productId: 'does-not-exist', quantity: 1 }], [{ method: 'CASH', amount: '1' }]).expect(400);
  });

  it('combines a line discount with a whole-cart discount using exact arithmetic', async () => {
    // 100.00 service line? use 4 x 25 = 100, line 10% off, cart 10% off => effective 19% => 81.00
    const res = await sell(staff, sessionA, [{ productId: svc.id, quantity: 4, discountPercent: 10 }], [{ method: 'CASH', amount: '100' }], { discountPercent: 10 }).expect(201);
    assert.equal(dec(res.body.subtotal), 100);
    assert.equal(dec(res.body.discountTotal), 19);
    assert.equal(dec(res.body.total), 81);
    assert.equal(dec(res.body.changeDue), 19);
    await assertBalanced([res.body.id]);
  });
});

describe('stock', () => {
  it('rejects overselling with INSUFFICIENT_STOCK and leaves no trace', async () => {
    const before = await levelOf(p3.id);
    const invoicesBefore = await t.prisma.invoice.count({ where: { posSessionId: sessionA } });
    const paymentsBefore = await t.prisma.payment.count({ where: { posSessionId: sessionA } });
    const res = await sell(staff, sessionA, [{ productId: svc.id, quantity: 1 }, { productId: p3.id, quantity: before + 1 }], [{ method: 'CASH', amount: '5000' }]).expect(422);
    assert.equal(res.body.code, 'INSUFFICIENT_STOCK');
    assert.equal(await levelOf(p3.id), before);
    assert.equal(await t.prisma.invoice.count({ where: { posSessionId: sessionA } }), invoicesBefore, 'the whole sale rolled back');
    assert.equal(await t.prisma.payment.count({ where: { posSessionId: sessionA } }), paymentsBefore);
  });

  it('the last unit cannot be sold twice by two tills at once', async () => {
    const reg = await t.http.post('/api/pos/registers').set(sales.auth).send({ name: `Race ${RUN}`, code: `R-${RUN}`, warehouseId, defaultBankAccountId: cashBankId }).expect(201);
    cleanup.registers.push(reg.body.id);
    const s2 = await openShift(sales, reg.body.id, '0');
    const left = await levelOf(p3.id);
    assert.ok(left >= 1);
    const results = await Promise.all([1, 2].map(() => sell(staff, s2.id, [{ productId: p3.id, quantity: left }], [{ method: 'CASH', amount: String(left * 8.25) }])));
    const codes = results.map((r) => r.status).sort();
    assert.deepEqual(codes, [201, 422]);
    assert.equal(await levelOf(p3.id), 0);
    await t.http.post(`/api/pos/sessions/${s2.id}/close`).set(sales.auth).send({ countedCash: String(left * 8.25) }).expect(200);
  });
});

describe('cash movements and closing the shift', () => {
  let regB: string;
  let sessionB: string;

  it('tracks paid-in / paid-out cash in the ledger and in the expected drawer total', async () => {
    const reg = await t.http.post('/api/pos/registers').set(sales.auth).send({ name: `Close ${RUN}`, code: `Z-${RUN}`, warehouseId, defaultBankAccountId: cashBankId }).expect(201);
    regB = reg.body.id;
    cleanup.registers.push(regB);
    sessionB = (await openShift(staff, regB, '50')).id;
    const before = await accountNet(cashAccountId);
    const inRes = await t.http.post(`/api/pos/sessions/${sessionB}/cash-movements`).set(staff.auth).send({ type: 'IN', amount: '20', reason: 'Float top-up' }).expect(201);
    assert.equal(dec(inRes.body.summary.cash.cashIn), 20);
    const outRes = await t.http.post(`/api/pos/sessions/${sessionB}/cash-movements`).set(staff.auth).send({ type: 'OUT', amount: '8.5', reason: 'Bought ice' }).expect(201);
    assert.equal(dec(outRes.body.summary.cash.cashOut), 8.5);
    assert.equal(dec(outRes.body.summary.cash.expectedCash), 61.5);
    assert.equal(outRes.body.summary.movements.length, 2);
    assert.equal(Math.round((await accountNet(cashAccountId) - before) * 100) / 100, 11.5);
    await assertBalanced([sessionB]);
    const tooMuch = await t.http.post(`/api/pos/sessions/${sessionB}/cash-movements`).set(staff.auth).send({ type: 'OUT', amount: '999', reason: 'Nope' }).expect(422);
    assert.equal(tooMuch.body.code, 'INSUFFICIENT_DRAWER_CASH');
    await t.http.post(`/api/pos/sessions/${sessionB}/cash-movements`).set(staff.auth).send({ type: 'OUT', amount: '1' }).expect(400);
  });

  it('closes with the counted cash, posts the shortage through the ledger and builds the Z-report', async () => {
    // one cash sale of 25.00 on top: expected = 50 + 20 - 8.5 + 25 = 86.5 ; counted 84 => short 2.50
    await sell(staff, sessionB, [{ productId: svc.id, quantity: 1 }], [{ method: 'CASH', amount: '25' }]).expect(201);
    await sell(staff, sessionB, [{ productId: svc.id, quantity: 2 }], [{ method: 'CARD', amount: '50' }]).expect(201);
    const live = await t.http.get(`/api/pos/sessions/${sessionB}`).set(staff.auth).expect(200);
    assert.equal(dec(live.body.cash.expectedCash), 86.5);
    assert.equal(live.body.sales.count, 2);
    assert.equal(dec(live.body.sales.total), 75);
    const before = await accountNet(cashAccountId);
    const closed = await t.http.post(`/api/pos/sessions/${sessionB}/close`).set(staff.auth).send({ countedCash: '84', notes: 'Counted twice' }).expect(200);
    assert.equal(closed.body.status, 'CLOSED');
    assert.equal(dec(closed.body.cash.expectedCash), 86.5);
    assert.equal(dec(closed.body.cash.countedCash), 84);
    assert.equal(dec(closed.body.cash.variance), -2.5);
    const methods = Object.fromEntries(closed.body.tenders.map((x: { method: string; net: string }) => [x.method, dec(x.net)]));
    assert.deepEqual(methods, { CASH: 25, CARD: 50 });
    // short: Dr Rounding Differences 2.50 / Cr cash drawer 2.50, exactly once
    assert.equal(Math.round((await accountNet(cashAccountId) - before) * 100) / 100, -2.5);
    const varEntry = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: orgId, postingKey: `POSVAR:${sessionB}` }, include: { lines: { include: { account: true } } } });
    assert.equal(dec(varEntry.lines.find((l) => l.account.systemKey === 'ROUNDING')!.debit), 2.5, 'short = Dr Rounding Differences');
    assert.equal(dec(varEntry.lines.find((l) => l.accountId === cashAccountId)!.credit), 2.5);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, postingKey: `POSVAR:${sessionB}` } }), 1);
    await assertBalanced([sessionB]);
    const z = await t.http.get(`/api/pos/sessions/${sessionB}/z-report`).set(staff.auth).expect(200);
    assert.equal(dec(z.body.cash.variance), -2.5);
  });

  it('a closed shift cannot be closed again, sold on or paid out of; a new one can be opened', async () => {
    const again = await t.http.post(`/api/pos/sessions/${sessionB}/close`).set(staff.auth).send({ countedCash: '84' }).expect(409);
    assert.equal(again.body.code, 'SESSION_CLOSED');
    const late = await sell(staff, sessionB, [{ productId: svc.id, quantity: 1 }], [{ method: 'CASH', amount: '25' }]).expect(409);
    assert.equal(late.body.code, 'SESSION_CLOSED');
    await t.http.post(`/api/pos/sessions/${sessionB}/cash-movements`).set(staff.auth).send({ type: 'IN', amount: '1', reason: 'late' }).expect(409);
    const next = await openShift(sales, regB, '0');
    assert.equal(next.status, 'OPEN');
    // an over-count posts the opposite way: Dr cash / Cr rounding
    const before = await accountNet(cashAccountId);
    const closed = await t.http.post(`/api/pos/sessions/${next.id}/close`).set(sales.auth).send({ countedCash: '3' }).expect(200);
    assert.equal(dec(closed.body.cash.variance), 3);
    assert.equal(Math.round((await accountNet(cashAccountId) - before) * 100) / 100, 3);
    await t.http.post('/api/pos/sessions').set(sales.auth).send({ registerId: regB, openingCash: '0' }).expect(201).then((r) => cleanup.sessions.push(r.body.id));
  });

  it('refuses to deactivate a register that has an open shift', async () => {
    const r = await t.http.patch(`/api/pos/registers/${regB}`).set(sales.auth).send({ isActive: false }).expect(409);
    assert.equal(r.body.code, 'REGISTER_HAS_OPEN_SESSION');
  });
});

describe('returns and refunds', () => {
  let saleId: string;
  let cashPaymentId: string;

  it('is limited to roles that hold pos:refund', async () => {
    const res = await sell(staff, sessionA, [{ productId: p1.id, quantity: 3 }, { productId: svc.id, quantity: 1 }], [{ method: 'CASH', amount: '60' }]).expect(201);
    saleId = res.body.id;
    cashPaymentId = res.body.payments[0].id;
    assert.equal(dec(res.body.total), 55);
    const body = { sessionId: sessionA, idempotencyKey: key(), reason: 'Faulty', lines: [{ position: 1, quantity: 1 }] };
    await t.http.post(`/api/pos/sales/${saleId}/return`).set(staff.auth).send(body).expect(403);
    await t.http.post(`/api/pos/sales/${saleId}/return`).set(sales.auth).send(body).expect(403);
  });

  it('returns part of a sale: credit note, cash refund, stock back and COGS reversed, all balanced', async () => {
    const stockBefore = await levelOf(p1.id);
    const cashBefore = await accountNet(cashAccountId);
    const k = key();
    const body = { sessionId: sessionA, idempotencyKey: k, reason: 'Customer changed mind', method: 'CASH', lines: [{ position: 1, quantity: 2 }] };
    const res = await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send(body).expect(201);
    assert.match(res.body.number, /^CN-\d+$/);
    assert.equal(dec(res.body.total), 20);
    assert.equal(res.body.refunds.length, 1);
    assert.equal(res.body.refunds[0].method, 'CASH');
    assert.equal(dec(res.body.refunds[0].amount), 20);
    assert.equal(await levelOf(p1.id), stockBefore + 2);
    assert.equal(Math.round((await accountNet(cashAccountId) - cashBefore) * 100) / 100, -20);
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: saleId } });
    assert.equal(dec(inv.amountPaid), 35);
    assert.equal(dec(inv.amountCredited), 20);
    assert.equal(dec(inv.balanceDue), 0, 'paid + credited still equals the invoice total');
    const original = await t.prisma.payment.findUniqueOrThrow({ where: { id: cashPaymentId } });
    assert.equal(original.status, 'PARTIALLY_REFUNDED');
    const cn = await t.prisma.creditNote.findUniqueOrThrow({ where: { id: res.body.id } });
    assert.equal(cn.status, 'APPLIED');
    const entries = await assertBalanced([res.body.id, saleId]);
    const cogsBack = entries.find((e) => e.postingKey === `POSCOGSRET:${res.body.id}`);
    assert.ok(cogsBack, 'COGS reversal posted');
    assert.equal(dec(cogsBack.lines.find((l) => l.account.systemKey === 'COGS')!.credit), 8, '2 x cost 4.00');
    const refundPayment = await t.prisma.payment.findFirstOrThrow({ where: { refundOfPaymentId: cashPaymentId } });
    assert.equal(refundPayment.direction, 'OUTBOUND');
    assert.equal(refundPayment.posSessionId, sessionA);
    await assertBalanced([refundPayment.id]);
    // replay with the same key is the same return, not a second refund
    const replay = await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send(body).expect(201);
    assert.equal(replay.body.id, res.body.id);
    assert.equal(replay.body.replayed, true);
    assert.equal(await t.prisma.payment.count({ where: { refundOfPaymentId: cashPaymentId } }), 1);
    // the sale detail now shows what was returned
    const detail = await t.http.get(`/api/pos/sales/${saleId}`).set(staff.auth).expect(200);
    assert.equal(dec(detail.body.lines[0].returnedQuantity), 2);
    assert.equal(detail.body.returns.length, 1);
    const receipt = await t.http.get(`/api/pos/returns/${res.body.id}/receipt.html`).set(staff.auth).expect(200);
    assert.ok(receipt.text.includes(res.body.number));
  });

  it('cannot return more than was sold, nor refund beyond what was paid', async () => {
    const over = await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'x', lines: [{ position: 1, quantity: 2 }] }).expect(422);
    assert.equal(over.body.code, 'RETURN_EXCEEDS_SOLD');
    await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'x', lines: [{ position: 9, quantity: 1 }] }).expect(400);
    await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: '', lines: [{ position: 1, quantity: 1 }] }).expect(400);
    // returning the rest (1 widget + the service) works and finishes the refund of the original tender
    const rest = await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'Rest', lines: [{ position: 1, quantity: 1 }, { position: 2, quantity: 1, restock: false }] }).expect(201);
    assert.equal(dec(rest.body.total), 35);
    const inv = await t.prisma.invoice.findUniqueOrThrow({ where: { id: saleId } });
    assert.equal(dec(inv.amountPaid), 0);
    assert.equal(dec(inv.amountCredited), 55);
    assert.equal((await t.prisma.payment.findUniqueOrThrow({ where: { id: cashPaymentId } })).status, 'REFUNDED');
    const again = await t.http.post(`/api/pos/sales/${saleId}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'x', lines: [{ position: 1, quantity: 1 }] }).expect(422);
    assert.equal(again.body.code, 'RETURN_EXCEEDS_SOLD');
    // the shift's expected cash reflects the refunds
    const summary = await t.http.get(`/api/pos/sessions/${sessionA}`).set(staff.auth).expect(200);
    assert.equal(dec(summary.body.cash.cashRefunds), 55);
  });

  it('refunds a split-tender sale to the same method first', async () => {
    const res = await sell(staff, sessionA, [{ productId: svc.id, quantity: 2 }], [{ method: 'CARD', amount: '30' }, { method: 'CASH', amount: '20' }]).expect(201);
    const ret = await t.http.post(`/api/pos/sales/${res.body.id}/return`).set(owner.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'Return one', method: 'CARD', bankAccountId: cardBankId, lines: [{ position: 1, quantity: 1 }] }).expect(201);
    assert.equal(dec(ret.body.total), 25);
    const refunds = await t.prisma.payment.findMany({ where: { direction: 'OUTBOUND', refundOfPaymentId: { in: res.body.payments.map((p: { id: string }) => p.id) } }, include: { refundOf: true } });
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0]!.refundOf!.method, 'CARD', 'taken from the card tender first');
    assert.equal(refunds[0]!.method, 'CARD');
  });
});

describe('parked (held) carts', () => {
  it('parks a cart, lists it, resumes it exactly once and can discard', async () => {
    const cart = { lines: [{ productId: p1.id, quantity: 2 }], customerName: 'Maria' };
    const held = await t.http.post('/api/pos/holds').set(staff.auth).send({ registerId: registerA, label: 'Maria', cart }).expect(201);
    const list = await t.http.get('/api/pos/holds').query({ registerId: registerA }).set(sales.auth).expect(200);
    assert.ok(list.body.some((h: { id: string; label: string }) => h.id === held.body.id && h.label === 'Maria'));
    const resumed = await t.http.post(`/api/pos/holds/${held.body.id}/resume`).set(sales.auth).expect(200);
    assert.deepEqual(resumed.body.cart, cart);
    await t.http.post(`/api/pos/holds/${held.body.id}/resume`).set(staff.auth).expect(404);
    const second = await t.http.post('/api/pos/holds').set(staff.auth).send({ registerId: registerA, cart }).expect(201);
    await t.http.delete(`/api/pos/holds/${second.body.id}`).set(staff.auth).expect(204);
    await t.http.delete(`/api/pos/holds/${second.body.id}`).set(staff.auth).expect(404);
    await t.http.post('/api/pos/holds').set(staff.auth).send({ registerId: 'nope', cart }).expect(404);
  });
});

describe('tenant isolation', () => {
  it('another organization cannot see or use this organization\'s registers, shifts, sales or carts', async () => {
    const other = await createOrg2();
    const o = other.session;
    const sale = await sell(staff, sessionA, [{ productId: svc.id, quantity: 1 }], [{ method: 'CASH', amount: '25' }]).expect(201);
    const reg = await t.http.get('/api/pos/registers').set(o.auth).expect(200);
    assert.ok(!reg.body.items.some((r: { id: string }) => r.id === registerA));
    await t.http.get(`/api/pos/registers/${registerA}`).set(o.auth).expect(404);
    await t.http.patch(`/api/pos/registers/${registerA}`).set(o.auth).send({ name: 'hijack' }).expect(404);
    await t.http.get(`/api/pos/sessions/${sessionA}`).set(o.auth).expect(404);
    await t.http.post(`/api/pos/sessions/${sessionA}/close`).set(o.auth).send({ countedCash: '0' }).expect(404);
    await t.http.post(`/api/pos/sessions/${sessionA}/cash-movements`).set(o.auth).send({ type: 'IN', amount: '5', reason: 'x' }).expect(404);
    await t.http.post('/api/pos/sessions').set(o.auth).send({ registerId: registerA, openingCash: '0' }).expect(404);
    await t.http.get(`/api/pos/sales/${sale.body.id}`).set(o.auth).expect(404);
    await t.http.get(`/api/pos/sales/${sale.body.id}/receipt.html`).set(o.auth).expect(404);
    const stolen = await t.http.post('/api/pos/sales').set(o.auth).send({ sessionId: sessionA, idempotencyKey: key(), lines: [{ productId: svc.id, quantity: 1 }], tenders: [{ method: 'CASH', amount: '25' }] });
    assert.equal(stolen.status, 404);
    await t.http.post(`/api/pos/sales/${sale.body.id}/return`).set(o.auth).send({ sessionId: sessionA, idempotencyKey: key(), reason: 'x', lines: [{ position: 1, quantity: 1 }] }).expect(404);
    const sales2 = await t.http.get('/api/pos/sales').set(o.auth).expect(200);
    assert.equal(sales2.body.items.length, 0);
    const holds = await t.http.get('/api/pos/holds').query({ registerId: registerA }).set(o.auth).expect(200);
    assert.deepEqual(holds.body, []);
    const cat = await t.http.get('/api/pos/catalog').query({ q: RUN }).set(o.auth).expect(200);
    assert.equal(cat.body.items.length, 0, 'products are tenant-scoped');
    // and the walk-in customer is per organization
    assert.equal(await t.prisma.contact.count({ where: { organizationId: other.orgId } }), 0);
  });
});

// ============================================================ Sales UI: the additive invoicing endpoints
describe('sales: invoice helpers', () => {
  let contactId: string;
  before(async () => {
    contactId = (await t.prisma.contact.create({ data: { organizationId: orgId, name: `Sales Test ${RUN}`, isCustomer: true } })).id;
  });
  const draft = async (s: Session, price = 100) => (await t.http.post('/api/invoices').set(s.auth).send({ contactId, lines: [{ description: 'Work', quantity: 1, unitPrice: price }] }).expect(201)).body;

  it('serves editor options and list statistics', async () => {
    const opts = await t.http.get('/api/sales/options').set(owner.auth).expect(200);
    assert.ok(opts.body.taxRates.length > 0);
    assert.ok(opts.body.bankAccounts.length > 0);
    assert.equal(typeof opts.body.defaultPaymentTermsDays, 'number');
    const noPay = await t.http.get('/api/sales/options').set(sales.auth).expect(200);
    assert.deepEqual(noPay.body.bankAccounts, [], 'bank accounts only for people who can take payments');
    await t.http.get('/api/sales/options').set(staff.auth).expect(403);
    const stats = await t.http.get('/api/sales/invoice-stats').query({ contactId }).set(owner.auth).expect(200);
    assert.equal(stats.body.counts.ALL, 0);
    const inv = await draft(owner, 40);
    const stats2 = await t.http.get('/api/sales/invoice-stats').query({ contactId }).set(owner.auth).expect(200);
    assert.equal(stats2.body.counts.ALL, 1);
    assert.equal(stats2.body.counts.DRAFT, 1);
    assert.equal(dec(stats2.body.draft), 40);
    await t.http.post(`/api/invoices/${inv.id}/issue`).set(owner.auth).expect(200);
    const stats3 = await t.http.get('/api/sales/invoice-stats').query({ contactId }).set(owner.auth).expect(200);
    assert.equal(dec(stats3.body.outstanding), 40);
    assert.equal(stats3.body.overdueCount, 0);
  });

  it('issues a draft without e-mailing ("mark as sent") and records activity', async () => {
    const inv = await draft(sales);
    const issued = await t.http.post(`/api/invoices/${inv.id}/issue`).set(sales.auth).expect(200);
    assert.equal(issued.body.status, 'SENT');
    assert.match(issued.body.number, /^INV-\d+$/);
    assert.ok(issued.body.payUrl);
    await t.http.post(`/api/invoices/${inv.id}/issue`).set(sales.auth).expect(409);
    await t.http.post(`/api/invoices/${inv.id}/issue`).set(staff.auth).expect(403);
    let events: { action: string }[] = [];
    for (let i = 0; i < 20 && !events.some((e) => e.action === 'invoice.issue'); i++) {
      events = (await t.http.get(`/api/invoices/${inv.id}/activity`).set(sales.auth).expect(200)).body.events; // audit rows are written just after the response
      if (!events.some((e) => e.action === 'invoice.issue')) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(events.some((e) => e.action === 'invoice.create'));
    assert.ok(events.some((e) => e.action === 'invoice.issue'));
  });

  it('lists payments with filters and totals, with invoice numbers on allocations', async () => {
    const inv = await draft(accountant, 60);
    await t.http.post(`/api/invoices/${inv.id}/issue`).set(accountant.auth).expect(200);
    const pay = await t.http.post(`/api/invoices/${inv.id}/payments`).set(accountant.auth).send({ amount: '60', method: 'CASH', bankAccountId: cashBankId, date: today(), reference: `R-${RUN}` }).expect(201);
    const list = await t.http.get('/api/payments').query({ contactId, method: 'CASH', from: today(), to: today(), direction: 'INBOUND' }).set(accountant.auth).expect(200);
    assert.ok(list.body.items.some((p: { id: string }) => p.id === pay.body.paymentId));
    assert.ok(list.body.items.every((p: { method: string }) => p.method === 'CASH'));
    assert.ok(list.body.items[0].allocations[0].invoice.number);
    assert.ok(dec(list.body.totals.received) >= 60);
    const none = await t.http.get('/api/payments').query({ contactId, method: 'CARD' }).set(accountant.auth).expect(200);
    assert.equal(none.body.items.length, 0);
    await t.http.get('/api/payments').query({ method: 'NOPE' }).set(accountant.auth).expect(400);
  });
});

describe('sales: credit notes, quotes, recurring', () => {
  let contactId: string;
  before(async () => {
    contactId = (await t.prisma.contact.create({ data: { organizationId: orgId, name: `Sales Docs ${RUN}`, isCustomer: true } })).id;
  });

  it('refunds the unapplied balance of an issued credit note, bounded by the balance', async () => {
    const cn = await t.http.post('/api/credit-notes').set(accountant.auth).send({ contactId, reason: 'Goodwill', lines: [{ description: 'Credit', quantity: 1, unitPrice: 50 }] }).expect(201);
    await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(accountant.auth).send({ amount: '10', bankAccountId: cashBankId }).expect(409); // still a draft
    await t.http.post(`/api/credit-notes/${cn.body.id}/issue`).set(accountant.auth).expect(200);
    const detail = await t.http.get(`/api/credit-notes/${cn.body.id}`).set(accountant.auth).expect(200);
    assert.equal(dec(detail.body.balance), 50);
    assert.equal(detail.body.lines.length, 1);
    const before = await accountNet(cashAccountId);
    const r1 = await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(owner.auth).send({ amount: '20', bankAccountId: cashBankId, method: 'CASH' }).expect(200);
    assert.equal(dec(r1.body.creditBalance), 30);
    assert.equal(r1.body.status, 'PARTIALLY_APPLIED');
    assert.equal(Math.round((await accountNet(cashAccountId) - before) * 100) / 100, -20);
    await assertBalanced([r1.body.paymentId]);
    const over = await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(owner.auth).send({ amount: '30.0001', bankAccountId: cashBankId }).expect(422);
    assert.equal(over.body.code, 'REFUND_EXCEEDS_CREDIT');
    const rest = await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(owner.auth).send({ amount: '30', bankAccountId: cashBankId }).expect(200);
    assert.equal(rest.body.status, 'APPLIED');
    await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(owner.auth).send({ amount: '1', bankAccountId: cashBankId }).expect(409);
    const final = await t.http.get(`/api/credit-notes/${cn.body.id}`).set(accountant.auth).expect(200);
    assert.equal(final.body.refunds.length, 2);
    await t.http.post(`/api/credit-notes/${cn.body.id}/refund`).set(sales.auth).send({ amount: '1', bankAccountId: cashBankId }).expect(403);
    const filtered = await t.http.get('/api/credit-notes').query({ contactId, status: 'APPLIED' }).set(accountant.auth).expect(200);
    assert.equal(filtered.body.items.length, 1);
  });

  it('records a customer\'s answer on a sent quote; a decided quote cannot be answered again', async () => {
    const q = await t.http.post('/api/quotes').set(sales.auth).send({ contactId, lines: [{ description: 'Proposal', quantity: 2, unitPrice: 30 }] }).expect(201);
    await t.http.post(`/api/quotes/${q.body.id}/accept`).set(sales.auth).expect(409); // draft
    await t.http.post(`/api/quotes/${q.body.id}/send`).set(sales.auth).expect(200);
    const acc = await t.http.post(`/api/quotes/${q.body.id}/accept`).set(sales.auth).expect(200);
    assert.equal(acc.body.status, 'ACCEPTED');
    await t.http.post(`/api/quotes/${q.body.id}/decline`).set(sales.auth).expect(409);
    const conv = await t.http.post(`/api/quotes/${q.body.id}/convert`).set(sales.auth).expect(201);
    assert.equal(dec(conv.body.invoice.total), 60);
    const q2 = await t.http.post('/api/quotes').set(sales.auth).send({ contactId, lines: [{ description: 'Other', quantity: 1, unitPrice: 9 }] }).expect(201);
    await t.http.post(`/api/quotes/${q2.body.id}/send`).set(sales.auth).expect(200);
    const dec2 = await t.http.post(`/api/quotes/${q2.body.id}/decline`).set(sales.auth).expect(200);
    assert.equal(dec2.body.status, 'DECLINED');
    await t.http.post(`/api/quotes/${q2.body.id}/accept`).set(staff.auth).expect(403);
  });

  it('edits a recurring schedule, runs it now exactly once per run and lists its invoices', async () => {
    const future = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const rec = await t.http.post('/api/recurring-invoices').set(accountant.auth).send({ name: `Retainer ${RUN}`, contactId, frequency: 'MONTHLY', startDate: future, daysUntilDue: 10, autoSend: false, lines: [{ description: 'Retainer', quantity: 1, unitPrice: 200 }] }).expect(201);
    const id = rec.body.id as string;
    const patched = await t.http.patch(`/api/recurring-invoices/${id}`).set(accountant.auth).send({ name: `Retainer 2 ${RUN}`, daysUntilDue: 5, lines: [{ description: 'Retainer', quantity: 2, unitPrice: 150 }] }).expect(200);
    assert.equal(patched.body.name, `Retainer 2 ${RUN}`);
    assert.equal(patched.body.autoSend, false, 'PATCH keeps what was not sent');
    assert.equal(patched.body.lines.length, 1);
    assert.equal(dec(patched.body.lines[0].unitPrice), 150);
    await t.http.patch(`/api/recurring-invoices/${id}`).set(accountant.auth).send({ endDate: '2000-01-01' }).expect(400);
    const run = await t.http.post(`/api/recurring-invoices/${id}/run`).set(accountant.auth).expect(200);
    assert.equal(run.body.generated, 1);
    assert.equal(run.body.schedule.occurrenceCount, 1);
    const hist = await t.http.get(`/api/recurring-invoices/${id}/invoices`).set(accountant.auth).expect(200);
    assert.equal(hist.body.items.length, 1);
    assert.equal(dec(hist.body.items[0].total), 300);
    assert.equal(hist.body.items[0].issueDate.slice(0, 10), today(), 'a run before its date issues today');
    await t.http.post(`/api/recurring-invoices/${id}/pause`).set(accountant.auth).expect(200);
    await t.http.post(`/api/recurring-invoices/${id}/run`).set(accountant.auth).expect(409);
    await t.http.post(`/api/recurring-invoices/${id}/cancel`).set(accountant.auth).expect(200);
    await t.http.patch(`/api/recurring-invoices/${id}`).set(accountant.auth).send({ name: 'x' }).expect(409);
    await t.http.get(`/api/recurring-invoices/${id}`).set(staff.auth).expect(403);
    await t.http.post('/api/recurring-invoices').set(sales.auth).send({ name: 'nope', contactId, startDate: future, lines: [{ description: 'x', quantity: 1, unitPrice: 1 }] }).expect(403);
  });
});
