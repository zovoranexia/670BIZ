import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
let accountant: Session;
let sales: Session;
let staff: Session;
const RUN = `ip${uid()}`;
const today = () => new Date().toISOString().slice(0, 10);
const num = (v: unknown) => Number(String(v));

let orgId: string;
let bankId: string;
let taxId: string;
let supplierId: string;
let whA: string; // dedicated test warehouses (never the shared default)
let whB: string;

interface Other {
  orgId: string;
  session: Session;
}
let other: Other;

async function addOrg(label: string): Promise<Other> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} ${RUN}`, slug } });
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'INVENTORY', 'PURCHASES', 'CRM'].map((module) => ({ organizationId: org.id, module: module as never })) });
  const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: hash } });
  const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'OWNER' } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: org.id, roleId: role.id, status: 'ACTIVE' } });
  return { orgId: org.id, session: await login(t, email, PASSWORD, slug) };
}

async function newProduct(extra: Record<string, unknown> = {}, session = owner) {
  const res = await t.http.post('/api/inventory/products').set(session.auth).send({ sku: `${RUN}-${uid()}`, name: `Item ${uid()}`, type: 'PRODUCT', trackInventory: true, salePrice: '10', costPrice: '1', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: string; sku: string };
}
const adjust = (body: object, session = owner) => t.http.post('/api/inventory/stock/adjustments').set(session.auth).send(body);
async function level(productId: string, warehouseId: string) {
  const l = await t.prisma.stockLevel.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } });
  return { qty: num(l?.quantity ?? 0), avg: num(l?.averageCost ?? 0) };
}
async function trialBalanced() {
  const tb = await t.http.get('/api/accounting/reports/trial-balance').set(owner.auth).expect(200);
  return tb.body.balanced as boolean;
}
async function newSupplier(extra: object = {}) {
  const res = await t.http.post('/api/crm/suppliers').set(owner.auth).send({ name: `Supplier ${RUN} ${uid()}`, email: `sup-${uid()}@example.test`, ...extra }).expect(201);
  return res.body.id as string;
}
async function bill(lines: object[], extra: object = {}, session = owner) {
  const res = await t.http.post('/api/purchasing/bills').set(session.auth).send({ supplierId, lines, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

before(async () => {
  t = await boot();
  [owner, accountant, sales, staff] = await Promise.all([login(t, DEMO.owner), login(t, DEMO.accountant), login(t, DEMO.sales), login(t, DEMO.staff)]);
  orgId = owner.orgId;
  bankId = (await t.prisma.bankAccount.findFirstOrThrow({ where: { organizationId: orgId, isDefault: true } })).id;
  taxId = (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: orgId, name: 'Sample Tax (10%)' } })).id;
  supplierId = await newSupplier();
  whA = (await t.http.post('/api/inventory/warehouses').set(owner.auth).send({ name: `WH A ${RUN}`, code: `A${uid()}` }).expect(201)).body.id;
  whB = (await t.http.post('/api/inventory/warehouses').set(owner.auth).send({ name: `WH B ${RUN}`, code: `B${uid()}` }).expect(201)).body.id;
  other = await addOrg('iso');
});
after(async () => {
  await t.close();
});

describe('products', () => {
  it('enforces SKU and barcode uniqueness per organization with clear errors', async () => {
    const p = await newProduct({ barcode: `BC-${RUN}-1` });
    const dupSku = await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: p.sku.toLowerCase(), name: 'Other' }).expect(409);
    assert.equal(dupSku.body.code, 'DUPLICATE_SKU');
    const dupBc = await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: `${RUN}-${uid()}`, name: 'Other', barcode: `BC-${RUN}-1` }).expect(409);
    assert.equal(dupBc.body.code, 'DUPLICATE_BARCODE');
    // the same SKU is fine in another organization
    await t.http.post('/api/inventory/products').set(other.session.auth).send({ sku: p.sku, name: 'Same sku elsewhere' }).expect(201);
    // update to a taken SKU
    const q = await newProduct();
    const upd = await t.http.patch(`/api/inventory/products/${q.id}`).set(owner.auth).send({ sku: p.sku }).expect(409);
    assert.equal(upd.body.code, 'DUPLICATE_SKU');
  });

  it('validates input and the service/tracking rule', async () => {
    await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: '', name: 'x' }).expect(400);
    await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: `${RUN}-${uid()}`, name: 'x', salePrice: '-1' }).expect(400);
    const bad = await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: `${RUN}-${uid()}`, name: 'x', type: 'SERVICE', trackInventory: true }).expect(400);
    assert.equal(bad.body.code, 'SERVICE_NOT_TRACKABLE');
  });

  it('denies roles without product permissions (sales/accountant read only, staff cannot create)', async () => {
    for (const s of [sales, accountant, staff]) await t.http.post('/api/inventory/products').set(s.auth).send({ sku: `${RUN}-${uid()}`, name: 'nope' }).expect(403);
    await t.http.get('/api/inventory/products').set(sales.auth).expect(200);
  });

  it('soft delete: blocked while stock remains, hides the product, keeps history and reserves the SKU until restored', async () => {
    const p = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '3', unitCost: '2' }] }).expect(201);
    const blocked = await t.http.delete(`/api/inventory/products/${p.id}`).set(owner.auth).expect(409);
    assert.equal(blocked.body.code, 'PRODUCT_HAS_STOCK');
    await adjust({ warehouseId: whA, direction: 'OUT', reason: 'clear', items: [{ productId: p.id, quantity: '3' }] }).expect(201);
    await t.http.delete(`/api/inventory/products/${p.id}`).set(owner.auth).expect(204);
    const list = await t.http.get(`/api/inventory/products?q=${p.sku}`).set(owner.auth).expect(200);
    assert.equal(list.body.items.length, 0);
    const deleted = await t.http.get(`/api/inventory/products?q=${p.sku}&deleted=true`).set(owner.auth).expect(200);
    assert.equal(deleted.body.items.length, 1);
    const detail = await t.http.get(`/api/inventory/products/${p.id}`).set(owner.auth).expect(200);
    assert.ok(detail.body.deletedAt);
    const moves = await t.http.get(`/api/inventory/stock/movements?productId=${p.id}`).set(owner.auth).expect(200);
    assert.equal(moves.body.meta.total, 2, 'history survives');
    const reuse = await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: p.sku, name: 'again' }).expect(409);
    assert.equal(reuse.body.code, 'DUPLICATE_SKU');
    assert.equal(reuse.body.details.deleted, true);
    await t.http.delete(`/api/inventory/products/${p.id}`).set(owner.auth).expect(404);
    await t.http.post(`/api/inventory/products/${p.id}/restore`).set(owner.auth).expect(200);
    const again = await t.http.get(`/api/inventory/products?q=${p.sku}`).set(owner.auth).expect(200);
    assert.equal(again.body.items.length, 1);
  });

  it('detail shows stock by warehouse and where-used', async () => {
    const p = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '5', unitCost: '3' }] }).expect(201);
    const d = await t.http.get(`/api/inventory/products/${p.id}`).set(owner.auth).expect(200);
    assert.equal(d.body.stock.find((s: { warehouse: { id: string } }) => s.warehouse.id === whA).quantity, '5.0000');
    assert.equal(d.body.onHand, '5.0000');
    assert.equal(d.body.stockValue, '15.0000');
    assert.ok(Array.isArray(d.body.whereUsed.invoices) && Array.isArray(d.body.whereUsed.bills));
  });
});

describe('CSV import / export', () => {
  const csv = (rows: string[]) => ['sku,name,type,category,unit,salePrice,costPrice,taxRate,trackInventory,reorderLevel', ...rows].join('\n');
  it('dry run reports row errors; commit is all-or-nothing unless skipInvalid', async () => {
    const a = `${RUN}-CSV-${uid()}`;
    const b = `${RUN}-CSV-${uid()}`;
    const body = csv([`${a},Good one,PRODUCT,Imported ${RUN},pcs,10.50,4,,true,2`, `${b},,PRODUCT,,pcs,abc,4,,true,`, `${a},Dup in file,PRODUCT,,pcs,1,1,,,`, `${RUN}-X,Bad tax,PRODUCT,,pcs,1,1,No Such Tax,,`]);
    const dry = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: body }).expect(200);
    assert.equal(dry.body.dryRun, true);
    assert.equal(dry.body.totalRows, 4);
    assert.equal(dry.body.validRows, 1);
    assert.deepEqual(dry.body.categoriesToCreate, [`Imported ${RUN}`]);
    assert.deepEqual(dry.body.errors.map((e: { row: number }) => e.row), [3, 4, 5]);
    assert.ok(dry.body.errors[0].errors.some((m: string) => /Name is required/.test(m)) && dry.body.errors[0].errors.some((m: string) => /salePrice/.test(m)));
    assert.ok(dry.body.errors[1].errors.some((m: string) => /Duplicate SKU/.test(m)));
    assert.ok(dry.body.errors[2].errors.some((m: string) => /Unknown tax rate/.test(m)));
    assert.equal((await t.http.get(`/api/inventory/products?q=${a}`).set(owner.auth).expect(200)).body.items.length, 0, 'dry run writes nothing');

    const fail = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: body, dryRun: false }).expect(422);
    assert.equal(fail.body.code, 'IMPORT_HAS_ERRORS');
    assert.equal((await t.http.get(`/api/inventory/products?q=${a}`).set(owner.auth).expect(200)).body.items.length, 0);

    const ok = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: body, dryRun: false, skipInvalid: true }).expect(200);
    assert.equal(ok.body.created, 1);
    assert.equal(ok.body.committed, true);
    const found = (await t.http.get(`/api/inventory/products?q=${a}`).set(owner.auth).expect(200)).body.items[0];
    assert.equal(found.name, 'Good one');
    assert.equal(found.salePrice, '10.5000');
    assert.equal(found.category.name, `Imported ${RUN}`);

    // existing SKU needs updateExisting
    const again = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: csv([`${a},Renamed,,,,,,,,`]) }).expect(200);
    assert.equal(again.body.validRows, 0);
    const upd = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: csv([`${a},Renamed,,,,,,,,`]), dryRun: false, updateExisting: true }).expect(200);
    assert.equal(upd.body.updated, 1);
    assert.equal((await t.http.get(`/api/inventory/products/${found.id}`).set(owner.auth).expect(200)).body.name, 'Renamed');

    const exp = await t.http.get(`/api/inventory/products/export?q=${a}`).set(owner.auth).expect(200);
    assert.match(exp.headers['content-type'] ?? '', /text\/csv/);
    assert.ok(exp.text.includes(a) && exp.text.startsWith('sku,barcode,name'));
  });

  it('rejects a CSV without the required columns and requires product:create', async () => {
    const r = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: 'foo,bar\n1,2' }).expect(400);
    assert.equal(r.body.code, 'IMPORT_MISSING_COLUMNS');
    await t.http.post('/api/inventory/products/import').set(sales.auth).send({ csv: csv([]) }).expect(403);
  });
});

describe('warehouses', () => {
  it('keeps exactly one default, refuses to deactivate a stocked warehouse and the default', async () => {
    const list = await t.http.get('/api/inventory/warehouses').set(owner.auth).expect(200);
    assert.equal(list.body.filter((w: { isDefault: boolean }) => w.isDefault).length, 1);
    const w = (await t.http.post('/api/inventory/warehouses').set(owner.auth).send({ name: `WH C ${RUN}`, code: `C${uid()}` }).expect(201)).body;
    assert.equal(w.isDefault, false);
    const dup = await t.http.post('/api/inventory/warehouses').set(owner.auth).send({ name: 'x', code: w.code.toLowerCase() }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE_CODE');
    const def = list.body.find((x: { isDefault: boolean }) => x.isDefault);
    assert.equal((await t.http.patch(`/api/inventory/warehouses/${def.id}`).set(owner.auth).send({ isActive: false }).expect(409)).body.code, 'DEFAULT_WAREHOUSE');
    assert.equal((await t.http.patch(`/api/inventory/warehouses/${def.id}`).set(owner.auth).send({ isDefault: false }).expect(409)).body.code, 'DEFAULT_REQUIRED');

    const p = await newProduct();
    await adjust({ warehouseId: w.id, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '2', unitCost: '1' }] }).expect(201);
    assert.equal((await t.http.patch(`/api/inventory/warehouses/${w.id}`).set(owner.auth).send({ isActive: false }).expect(409)).body.code, 'WAREHOUSE_NOT_EMPTY');
    assert.equal((await t.http.delete(`/api/inventory/warehouses/${w.id}`).set(owner.auth).expect(409)).body.code, 'WAREHOUSE_IN_USE');
    await adjust({ warehouseId: w.id, direction: 'OUT', reason: 'empty', items: [{ productId: p.id, quantity: '2' }] }).expect(201);
    const off = await t.http.patch(`/api/inventory/warehouses/${w.id}`).set(owner.auth).send({ isActive: false }).expect(200);
    assert.equal(off.body.isActive, false);
    // inactive warehouses cannot receive stock
    assert.equal((await adjust({ warehouseId: w.id, direction: 'IN', reason: 'xx', items: [{ productId: p.id, quantity: '1' }] }).expect(409)).body.code, 'WAREHOUSE_INACTIVE');
    await t.http.post('/api/inventory/warehouses').set(staff.auth).send({ name: 'no', code: 'NO' }).expect(403);
  });
});

describe('stock engine', () => {
  it('moving-average cost is exact to the cent and the valuation posts a balanced entry', async () => {
    const p = await newProduct({ costPrice: '0' });
    const a1 = await adjust({ warehouseId: whA, direction: 'IN', reason: 'first lot', items: [{ productId: p.id, quantity: '10', unitCost: '4.00' }] }).expect(201);
    assert.ok(a1.body.journalEntryId);
    const je = await t.prisma.journalEntry.findFirstOrThrow({ where: { id: a1.body.journalEntryId }, include: { lines: { include: { account: true } } } });
    const dr = je.lines.reduce((s, l) => s + num(l.debit), 0);
    const cr = je.lines.reduce((s, l) => s + num(l.credit), 0);
    assert.equal(dr, 40);
    assert.equal(dr, cr);
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'INVENTORY')!.debit), 40);
    assert.ok(je.lines.some((l) => l.account.systemKey === 'UNCATEGORIZED_EXPENSE' && num(l.credit) === 40));

    await adjust({ warehouseId: whA, direction: 'IN', reason: 'second lot', items: [{ productId: p.id, quantity: '5', unitCost: '7.00' }] }).expect(201);
    assert.deepEqual(await level(p.id, whA), { qty: 15, avg: 5 }); // (40 + 35) / 15
    const out = await adjust({ warehouseId: whA, direction: 'OUT', reason: 'shrink', items: [{ productId: p.id, quantity: '3' }] }).expect(201);
    assert.equal(out.body.movements[0].unitCost, '5.0000');
    assert.equal(out.body.movements[0].totalCost, '15.0000');
    assert.equal(out.body.movements[0].balanceAfter, '12.0000');
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'third lot', items: [{ productId: p.id, quantity: '3', unitCost: '10.33' }] }).expect(201);
    assert.deepEqual(await level(p.id, whA), { qty: 15, avg: 6.066 }); // (60 + 30.99) / 15
    const g = await t.http.get(`/api/inventory/stock/levels?productId=${p.id}&warehouseId=${whA}`).set(owner.auth).expect(200);
    assert.equal(g.body.items[0].value, '90.9900');
    const dmg = await adjust({ warehouseId: whA, direction: 'DAMAGE', reason: 'water damage', items: [{ productId: p.id, quantity: '1' }] }).expect(201);
    assert.equal(dmg.body.movements[0].type, 'DAMAGE');
    assert.equal(dmg.body.movements[0].totalCost, '6.0660');
    assert.ok(await trialBalanced());
  });

  it('INSUFFICIENT_STOCK on over-issue; validation; permission', async () => {
    const p = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '2', unitCost: '1' }] }).expect(201);
    const r = await adjust({ warehouseId: whA, direction: 'OUT', reason: 'too much', items: [{ productId: p.id, quantity: '3' }] }).expect(422);
    assert.equal(r.body.code, 'INSUFFICIENT_STOCK');
    assert.deepEqual(await level(p.id, whA), { qty: 2, avg: 1 });
    await adjust({ warehouseId: whA, direction: 'OUT', reason: 'xx', items: [{ productId: p.id, quantity: '0' }] }).expect(400);
    await adjust({ warehouseId: whA, direction: 'OUT', reason: '', items: [{ productId: p.id, quantity: '1' }] }).expect(400);
    await adjust({ warehouseId: whA, direction: 'OUT', reason: 'denied', items: [{ productId: p.id, quantity: '1' }] }, accountant).expect(403);
    const svc = await newProduct({ type: 'SERVICE', trackInventory: false });
    assert.equal((await adjust({ warehouseId: whA, direction: 'IN', reason: 'svc', items: [{ productId: svc.id, quantity: '1' }] }).expect(400)).body.code, 'PRODUCT_NOT_TRACKED');
  });

  it('two concurrent issues of the last unit: exactly one wins', async () => {
    const p = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'last one', items: [{ productId: p.id, quantity: '1', unitCost: '2' }] }).expect(201);
    const results = await Promise.all([0, 1, 2, 3].map(() => adjust({ warehouseId: whA, direction: 'OUT', reason: 'race', items: [{ productId: p.id, quantity: '1' }] })));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 422, 422, 422]);
    assert.ok(results.filter((r) => r.status === 422).every((r) => r.body.code === 'INSUFFICIENT_STOCK'));
    assert.deepEqual(await level(p.id, whA), { qty: 0, avg: 2 });
  });

  it('adjustments are idempotent by key (no double stock, no double posting)', async () => {
    const p = await newProduct();
    const key = randomUUID();
    const body = { warehouseId: whA, direction: 'IN', reason: 'retry', idempotencyKey: key, items: [{ productId: p.id, quantity: '4', unitCost: '2.5' }] };
    const [a, b] = await Promise.all([adjust(body), adjust(body)]);
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.deepEqual(await level(p.id, whA), { qty: 4, avg: 2.5 });
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, sourceType: 'STOCK', sourceId: key } }), 1);
    assert.ok([a.body.replayed, b.body.replayed].includes(true));
  });

  it('opening stock: Dr Inventory / Cr Opening Balance Equity, only before other movements', async () => {
    const p = await newProduct();
    const r = await t.http.post('/api/inventory/stock/opening').set(owner.auth).send({ warehouseId: whB, items: [{ productId: p.id, quantity: '8', unitCost: '1.25' }] }).expect(201);
    assert.equal(r.body.movements[0].type, 'OPENING');
    const je = await t.prisma.journalEntry.findFirstOrThrow({ where: { id: r.body.journalEntryId }, include: { lines: { include: { account: true } } } });
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'OPENING_BALANCE_EQUITY')!.credit), 10);
    assert.equal((await t.http.post('/api/inventory/stock/opening').set(owner.auth).send({ warehouseId: whB, items: [{ productId: p.id, quantity: '1', unitCost: '1' }] }).expect(409)).body.code, 'OPENING_NOT_ALLOWED');
  });

  it('transfers are paired, share a transferGroupId, carry cost, have no ledger effect and are atomic', async () => {
    const p1 = await newProduct();
    const p2 = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p1.id, quantity: '10', unitCost: '3' }, { productId: p2.id, quantity: '1', unitCost: '9' }] }).expect(201);

    // second line fails -> the first line must roll back too
    const fail = await t.http.post('/api/inventory/stock/transfers').set(owner.auth).send({ fromWarehouseId: whA, toWarehouseId: whB, items: [{ productId: p1.id, quantity: '4' }, { productId: p2.id, quantity: '2' }] }).expect(422);
    assert.equal(fail.body.code, 'INSUFFICIENT_STOCK');
    assert.deepEqual(await level(p1.id, whA), { qty: 10, avg: 3 });
    assert.deepEqual(await level(p1.id, whB), { qty: 0, avg: 0 });
    assert.equal(await t.prisma.stockMovement.count({ where: { productId: { in: [p1.id, p2.id] }, type: { in: ['TRANSFER_IN', 'TRANSFER_OUT'] } } }), 0);

    const key = randomUUID();
    const body = { fromWarehouseId: whA, toWarehouseId: whB, note: 'rebalance', idempotencyKey: key, items: [{ productId: p1.id, quantity: '4' }, { productId: p2.id, quantity: '1' }] };
    const ok = await t.http.post('/api/inventory/stock/transfers').set(owner.auth).send(body).expect(201);
    assert.equal(ok.body.movements.length, 4);
    assert.ok(ok.body.movements.every((m: { transferGroupId: string }) => m.transferGroupId === key));
    assert.deepEqual(await level(p1.id, whA), { qty: 6, avg: 3 });
    assert.deepEqual(await level(p1.id, whB), { qty: 4, avg: 3 });
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, sourceType: 'STOCK', sourceId: key } }), 0, 'no ledger effect');
    assert.equal(ok.body.movements.filter((m: { journalEntryId: string | null }) => m.journalEntryId).length, 0);
    const replay = await t.http.post('/api/inventory/stock/transfers').set(owner.auth).send(body).expect(201);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(await level(p1.id, whB), { qty: 4, avg: 3 }, 'replay moves nothing');
    assert.equal((await t.http.post('/api/inventory/stock/transfers').set(owner.auth).send({ ...body, idempotencyKey: undefined, toWarehouseId: whA }).expect(400)).body.code, 'SAME_WAREHOUSE');
  });

  it('opposite concurrent transfers do not deadlock', async () => {
    const p = await newProduct();
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '20', unitCost: '1' }] }).expect(201);
    await adjust({ warehouseId: whB, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '20', unitCost: '1' }] }).expect(201);
    const calls = [0, 1, 2, 3].map((i) => t.http.post('/api/inventory/stock/transfers').set(owner.auth).send(i % 2 ? { fromWarehouseId: whA, toWarehouseId: whB, items: [{ productId: p.id, quantity: '1' }] } : { fromWarehouseId: whB, toWarehouseId: whA, items: [{ productId: p.id, quantity: '1' }] }));
    const res = await Promise.all(calls);
    assert.ok(res.every((r) => r.status === 201), JSON.stringify(res.map((r) => r.body)));
    const a = await level(p.id, whA);
    const b = await level(p.id, whB);
    assert.equal(a.qty + b.qty, 40);
  });

  it('low-stock alerts and the stock summary', async () => {
    const p = await newProduct({ reorderLevel: '5', reorderQuantity: '20' });
    await adjust({ warehouseId: whA, direction: 'IN', reason: 'seed', items: [{ productId: p.id, quantity: '2', unitCost: '1' }] }).expect(201);
    const low = await t.http.get(`/api/inventory/stock/low?q=${p.sku}`).set(owner.auth).expect(200);
    assert.equal(low.body.items.length, 1);
    assert.equal(low.body.items[0].shortfall, '3.0000');
    assert.equal(low.body.items[0].suggestedOrderQuantity, '20.0000');
    assert.equal((await t.http.get(`/api/inventory/products?lowStock=true&q=${p.sku}`).set(owner.auth).expect(200)).body.items[0].lowStock, true);
    const sum = await t.http.get('/api/inventory/stock/summary').set(owner.auth).expect(200);
    assert.ok(num(sum.body.totalValue) > 0 && sum.body.warehouses.some((w: { id: string }) => w.id === whA));
  });
});

describe('tenant isolation and permissions', () => {
  it('another organization cannot read or write these resources', async () => {
    const p = await newProduct();
    const o = other.session.auth;
    await t.http.get(`/api/inventory/products/${p.id}`).set(o).expect(404);
    await t.http.patch(`/api/inventory/products/${p.id}`).set(o).send({ name: 'hijack' }).expect(404);
    await t.http.delete(`/api/inventory/products/${p.id}`).set(o).expect(404);
    assert.equal((await t.http.get(`/api/inventory/products?q=${p.sku}`).set(o).expect(200)).body.items.length, 0);
    assert.equal((await t.http.patch(`/api/inventory/warehouses/${whA}`).set(o).send({ name: 'x' }).expect(404)).status, 404);
    assert.equal((await adjust({ warehouseId: whA, direction: 'IN', reason: 'xx', items: [{ productId: p.id, quantity: '1' }] }, other.session)).status, 404);
    const po = (await t.http.post('/api/purchasing/orders').set(owner.auth).send({ supplierId, lines: [{ description: 'x', quantity: '1', unitCost: '1' }] }).expect(201)).body;
    await t.http.get(`/api/purchasing/orders/${po.id}`).set(o).expect(404);
    await t.http.post(`/api/purchasing/orders/${po.id}/approve`).set(o).expect(404);
    assert.equal((await t.http.get('/api/purchasing/orders').set(o).expect(200)).body.meta.total, 0);
    const b = await bill([{ description: 'x', quantity: '1', unitCost: '1' }]);
    await t.http.get(`/api/purchasing/bills/${b.id}`).set(o).expect(404);
    assert.equal((await t.http.post('/api/purchasing/bills').set(o).send({ supplierId, lines: [{ description: 'x', quantity: '1', unitCost: '1' }] }).expect(400)).body.code, 'SUPPLIER_NOT_FOUND');
    await t.http.get(`/api/purchasing/suppliers/${supplierId}/summary`).set(o).expect(404);
  });

  it('roles without purchasing permissions are denied', async () => {
    for (const s of [staff, sales]) {
      await t.http.get('/api/purchasing/bills').set(s.auth).expect(403);
      await t.http.get('/api/purchasing/orders').set(s.auth).expect(403);
      await t.http.post('/api/purchasing/payments').set(s.auth).send({ supplierId, bankAccountId: bankId, method: 'CASH', allocations: [{ billId: 'x', amount: '1' }] }).expect(403);
    }
    await t.http.get('/api/inventory/stock/levels').set(staff.auth).expect(403);
    await t.http.get('/api/inventory/warehouses').set(sales.auth).expect(200);
  });
});

describe('purchase orders and goods receipt', () => {
  let tracked: { id: string; sku: string };
  let po: { id: string; status: string; lines: { id: string; quantity: string }[]; number: string; total: string };

  it('creates a draft with exact totals and a gap-free number, then edits it', async () => {
    tracked = await newProduct({ costPrice: '0', taxRateId: taxId });
    const res = await t.http.post('/api/purchasing/orders').set(owner.auth).send({
      supplierId, warehouseId: whA, reference: `REF-${RUN}`,
      lines: [{ productId: tracked.id, quantity: '10', unitCost: '4.55' }, { description: 'Freight', quantity: '1', unitCost: '12.345', taxRateId: null }],
    }).expect(201);
    po = res.body;
    assert.equal(po.status === 'DRAFT', true);
    assert.match(po.number, /^PO-\d+$/);
    // 10 x 4.55 = 45.50 + 10% tax 4.55 ; freight 12.3450 no tax
    assert.equal(res.body.subtotal, '57.8450');
    assert.equal(res.body.taxTotal, '4.5500');
    assert.equal(res.body.total, '62.3950');
    const patched = await t.http.patch(`/api/purchasing/orders/${po.id}`).set(owner.auth).send({ notes: 'only notes' }).expect(200);
    assert.equal(patched.body.total, '62.3950');
    assert.equal(patched.body.lines.length, 2);
    await t.http.post('/api/purchasing/orders').set(owner.auth).send({ supplierId, lines: [] }).expect(400);
    await t.http.post('/api/purchasing/orders').set(staff.auth).send({ supplierId, lines: [{ description: 'x', quantity: '1', unitCost: '1' }] }).expect(403);
  });

  it('cannot receive before approval; approve then send (email queued)', async () => {
    const lineId = po.lines[0]!.id;
    assert.equal((await t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(owner.auth).send({ lines: [{ lineId, quantity: '1' }] }).expect(409)).body.code, 'PO_NOT_RECEIVABLE');
    await t.http.post(`/api/purchasing/orders/${po.id}/approve`).set(owner.auth).expect(200);
    assert.equal((await t.http.patch(`/api/purchasing/orders/${po.id}`).set(owner.auth).send({ notes: 'late' }).expect(409)).body.code, 'PO_NOT_DRAFT');
    const sent = await t.http.post(`/api/purchasing/orders/${po.id}/send`).set(owner.auth).send({}).expect(200);
    assert.equal(sent.body.status, 'SENT');
    assert.equal(sent.body.emailQueued, true);
    await t.http.post(`/api/purchasing/orders/${po.id}/approve`).set(accountant.auth).expect(409);
  });

  it('partial receipts: PURCHASE_RECEIPT at PO cost, never above ordered, idempotent per receipt', async () => {
    const lineId = po.lines[0]!.id;
    const key = randomUUID();
    const first = await t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(owner.auth).send({ receiptKey: key, lines: [{ lineId, quantity: '6' }] }).expect(200);
    assert.equal(first.body.status, 'PARTIALLY_RECEIVED');
    assert.equal(first.body.replayed, false);
    assert.deepEqual(await level(tracked.id, whA), { qty: 6, avg: 4.55 });
    // replays (sequential and concurrent) change nothing
    const [r1, r2] = await Promise.all([1, 2].map(() => t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(owner.auth).send({ receiptKey: key, lines: [{ lineId, quantity: '6' }] })));
    assert.deepEqual([r1!.status, r2!.status], [200, 200]);
    assert.ok(r1!.body.replayed && r2!.body.replayed);
    assert.deepEqual(await level(tracked.id, whA), { qty: 6, avg: 4.55 });
    assert.equal(first.body.receipts.length + 0, 1);
    const over = await t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(owner.auth).send({ lines: [{ lineId, quantity: '5' }] }).expect(422);
    assert.equal(over.body.code, 'OVER_RECEIPT');
    assert.deepEqual(await level(tracked.id, whA), { qty: 6, avg: 4.55 });
    await t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(staff.auth).send({ lines: [{ lineId, quantity: '1' }] }).expect(403);

    const freight = po.lines[1]!.id;
    const done = await t.http.post(`/api/purchasing/orders/${po.id}/receive`).set(owner.auth).send({ lines: [{ lineId, quantity: '4' }, { lineId: freight, quantity: '1' }] }).expect(200);
    assert.equal(done.body.status, 'RECEIVED');
    assert.deepEqual(await level(tracked.id, whA), { qty: 10, avg: 4.55 });
    assert.equal(done.body.receipts.length, 2);
    const moves = await t.prisma.stockMovement.findMany({ where: { referenceType: 'PurchaseOrder', referenceId: po.id } });
    assert.equal(moves.length, 2);
    assert.ok(moves.every((m) => m.type === 'PURCHASE_RECEIPT'));
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, sourceId: po.id } }), 0, 'receipts post no ledger entry');
  });

  it('converts to a bill (received basis), posts it, and the order becomes BILLED; a second conversion has nothing to bill', async () => {
    const b = await t.http.post(`/api/purchasing/orders/${po.id}/convert-to-bill`).set(owner.auth).send({ supplierInvoiceNumber: `SI-${RUN}-1` }).expect(201);
    assert.equal(b.body.status, 'DRAFT');
    assert.equal(b.body.purchaseOrderId, po.id);
    assert.equal(b.body.total, '62.3950');
    assert.equal((await t.http.get(`/api/purchasing/orders/${po.id}`).set(owner.auth).expect(200)).body.status, 'BILLED');
    assert.equal((await t.http.post(`/api/purchasing/orders/${po.id}/convert-to-bill`).set(owner.auth).send({}).expect(409)).body.code, 'NOTHING_TO_BILL');
    const stockBefore = await level(tracked.id, whA);
    const posted = await t.http.post(`/api/purchasing/bills/${b.body.id}/post`).set(owner.auth).send({}).expect(200);
    assert.equal(posted.body.status, 'OPEN');
    assert.match(posted.body.number, /^BILL-\d+$/);
    assert.deepEqual(await level(tracked.id, whA), stockBefore, 'a PO bill does not receive stock a second time');
    await t.http.post(`/api/purchasing/orders/${po.id}/close`).set(owner.auth).expect(200);
  });

  it('cancel / delete rules, over-receipt tolerance can be configured', async () => {
    const mk = async () => (await t.http.post('/api/purchasing/orders').set(owner.auth).send({ supplierId, warehouseId: whA, lines: [{ productId: tracked.id, quantity: '10', unitCost: '1' }] }).expect(201)).body;
    const a = await mk();
    await t.http.delete(`/api/purchasing/orders/${a.id}`).set(owner.auth).expect(204);
    await t.http.get(`/api/purchasing/orders/${a.id}`).set(owner.auth).expect(404);
    const b = await mk();
    await t.http.post(`/api/purchasing/orders/${b.id}/send`).set(owner.auth).send({ email: false }).expect(200);
    await t.http.delete(`/api/purchasing/orders/${b.id}`).set(owner.auth).expect(409);
    await t.http.post(`/api/purchasing/orders/${b.id}/receive`).set(owner.auth).send({ lines: [{ lineId: b.lines[0].id, quantity: '2' }] }).expect(200);
    assert.equal((await t.http.post(`/api/purchasing/orders/${b.id}/cancel`).set(owner.auth).expect(409)).body.code, 'PO_NOT_CANCELLABLE');
    const closed = await t.http.post(`/api/purchasing/orders/${b.id}/close`).set(owner.auth).expect(200);
    assert.equal(closed.body.status, 'CLOSED');
    const c = await mk();
    await t.http.post(`/api/purchasing/orders/${c.id}/approve`).set(owner.auth).expect(200);
    assert.equal((await t.http.post(`/api/purchasing/orders/${c.id}/cancel`).set(owner.auth).expect(200)).body.status, 'CANCELLED');
  });
});

describe('bills, supplier payments and the ledger', () => {
  it('posting balances the books: Dr inventory/expense/input tax, Cr accounts payable; tracked lines receive stock', async () => {
    const p = await newProduct({ costPrice: '0' });
    const b = await bill([
      { productId: p.id, quantity: '5', unitCost: '2.50', taxRateId: taxId },
      { description: 'Office supplies', quantity: '2', unitCost: '10', taxRateId: null },
    ], { supplierInvoiceNumber: `SI-${RUN}-A` });
    assert.equal(b.status, 'DRAFT');
    assert.match(b.number, /^DRAFT-/);
    assert.equal(b.total, '33.7500'); // 12.50 + 1.25 tax + 20.00
    const posted = await t.http.post(`/api/purchasing/bills/${b.id}/post`).set(owner.auth).send({ warehouseId: whA }).expect(200);
    assert.equal(posted.body.status, 'OPEN');
    assert.equal(posted.body.balanceDue, '33.7500');
    const je = await t.prisma.journalEntry.findFirstOrThrow({ where: { id: posted.body.journalEntryId }, include: { lines: { include: { account: true } } } });
    const dr = je.lines.reduce((s, l) => s + num(l.debit), 0);
    const cr = je.lines.reduce((s, l) => s + num(l.credit), 0);
    assert.equal(dr, 33.75);
    assert.equal(cr, 33.75);
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'ACCOUNTS_PAYABLE')!.credit), 33.75);
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'TAX_RECEIVABLE')!.debit), 1.25);
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'INVENTORY')!.debit), 12.5);
    assert.equal(num(je.lines.find((l) => l.account.systemKey === 'UNCATEGORIZED_EXPENSE')!.debit), 20);
    assert.deepEqual(await level(p.id, whA), { qty: 5, avg: 2.5 });
    assert.ok(await trialBalanced());
    // not editable once posted; double post refused
    assert.equal((await t.http.patch(`/api/purchasing/bills/${b.id}`).set(owner.auth).send({ notes: 'x' }).expect(409)).body.code, 'BILL_NOT_DRAFT');
    assert.equal((await t.http.post(`/api/purchasing/bills/${b.id}/post`).set(owner.auth).send({}).expect(409)).body.code, 'BILL_NOT_DRAFT');
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, sourceType: 'BILL', sourceId: b.id } }), 1);
  });

  it('concurrent posting yields one entry; duplicate supplier invoice numbers are refused', async () => {
    const b = await bill([{ description: 'Race', quantity: '1', unitCost: '50' }], { supplierInvoiceNumber: `SI-${RUN}-R` });
    const res = await Promise.all([0, 1].map(() => t.http.post(`/api/purchasing/bills/${b.id}/post`).set(owner.auth).send({})));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, sourceType: 'BILL', sourceId: b.id } }), 1);
    const dup = await t.http.post('/api/purchasing/bills').set(owner.auth).send({ supplierId, supplierInvoiceNumber: `si-${RUN}-r`, lines: [{ description: 'again', quantity: '1', unitCost: '1' }] }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE_SUPPLIER_INVOICE');
    await t.http.post('/api/purchasing/bills').set(owner.auth).send({ supplierId, lines: [{ description: 'x', quantity: '1', unitCost: '-1' }] }).expect(400);
    await t.http.post('/api/purchasing/bills').set(owner.auth).send({ supplierId, lines: [{ description: 'x', quantity: '1', unitCost: '1', accountId: (await t.prisma.account.findFirstOrThrow({ where: { organizationId: orgId, type: 'REVENUE', isPostable: true } })).id }] }).expect(400);
  });

  it('payments: partial, multi-bill, no overpayment, race-safe, status and aging', async () => {
    const sup = await newSupplier();
    const mk = async (amount: string, due?: string) => {
      const b = await bill([{ description: 'Svc', quantity: '1', unitCost: amount }], { supplierId: sup, ...(due ? { billDate: due, dueDate: due } : {}) });
      return (await t.http.post(`/api/purchasing/bills/${b.id}/post`).set(owner.auth).send({}).expect(200)).body;
    };
    const b1 = await mk('100');
    const pay = (allocations: object[], extra: object = {}) => t.http.post('/api/purchasing/payments').set(owner.auth).send({ supplierId: sup, bankAccountId: bankId, method: 'BANK_TRANSFER', allocations, ...extra });

    assert.equal((await pay([{ billId: b1.id, amount: '100.0001' }]).expect(422)).body.code, 'OVERPAYMENT');
    const part = await pay([{ billId: b1.id, amount: '40' }]).expect(201);
    assert.equal(part.body.direction, 'OUTBOUND');
    assert.equal(part.body.amount, '40.0000');
    const afterPart = (await t.http.get(`/api/purchasing/bills/${b1.id}`).set(owner.auth).expect(200)).body;
    assert.equal(afterPart.status, 'PARTIALLY_PAID');
    assert.equal(afterPart.balanceDue, '60.0000');
    assert.equal(afterPart.allocations.length, 1);

    // race: two payments of 60 against a 60 balance -> only one succeeds
    const races = await Promise.all([0, 1].map(() => pay([{ billId: b1.id, amount: '60' }])));
    assert.deepEqual(races.map((r) => r.status).sort(), [201, 409]); // the loser finds the bill already PAID
    const paid = (await t.http.get(`/api/purchasing/bills/${b1.id}`).set(owner.auth).expect(200)).body;
    assert.equal(paid.status, 'PAID');
    assert.equal(paid.balanceDue, '0.0000');
    assert.equal(paid.amountPaid, '100.0000');
    assert.equal((await pay([{ billId: b1.id, amount: '1' }]).expect(409)).body.code, 'BILL_NOT_PAYABLE');

    // one payment, several bills; wrong supplier refused; idempotent by key
    const b2 = await mk('30');
    const b3 = await mk('70');
    const other2 = await mk('5');
    const key = randomUUID();
    const multi = await pay([{ billId: b2.id, amount: '30' }, { billId: b3.id, amount: '20' }], { idempotencyKey: key }).expect(201);
    assert.equal(multi.body.amount, '50.0000');
    assert.equal(multi.body.allocations.length, 2);
    const replay = await pay([{ billId: b2.id, amount: '30' }, { billId: b3.id, amount: '20' }], { idempotencyKey: key }).expect(201);
    assert.equal(replay.body.id, multi.body.id);
    assert.equal((await t.http.get(`/api/purchasing/bills/${b3.id}`).set(owner.auth).expect(200)).body.balanceDue, '50.0000');
    assert.equal((await pay([{ billId: b2.id, amount: '1' }, { billId: b2.id, amount: '1' }]).expect(400)).body.code, 'DUPLICATE_ALLOCATION');
    const wrong = await t.http.post('/api/purchasing/payments').set(owner.auth).send({ supplierId, bankAccountId: bankId, method: 'CASH', allocations: [{ billId: b3.id, amount: '5' }] }).expect(400);
    assert.equal(wrong.body.code, 'BILL_SUPPLIER_MISMATCH');
    const payEntry = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: orgId, sourceType: 'PAYMENT', sourceId: multi.body.id }, include: { lines: { include: { account: true } } } });
    assert.equal(num(payEntry.lines.find((l) => l.account.systemKey === 'ACCOUNTS_PAYABLE')!.debit), 50);
    assert.equal(num(payEntry.lines.find((l) => l.accountId !== payEntry.lines.find((x) => x.account.systemKey === 'ACCOUNTS_PAYABLE')!.accountId)!.credit), 50);

    // aging: an overdue bill lands in a late bucket and is shown as OVERDUE
    const old = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10);
    const late = await mk('12', old);
    const lateGet = (await t.http.get(`/api/purchasing/bills/${late.id}`).set(owner.auth).expect(200)).body;
    assert.equal(lateGet.effectiveStatus, 'OVERDUE');
    assert.ok(lateGet.daysOverdue >= 45);
    const overdueList = await t.http.get(`/api/purchasing/bills?status=OVERDUE&supplierId=${sup}`).set(owner.auth).expect(200);
    assert.deepEqual(overdueList.body.items.map((b: { id: string }) => b.id), [late.id]);
    const aging = await t.http.get('/api/purchasing/bills/aging').set(owner.auth).expect(200);
    const row = aging.body.suppliers.find((s: { supplierId: string }) => s.supplierId === sup);
    assert.equal(row.days31to60, '12.0000');
    assert.equal(row.current, '55.0000'); // b3 remainder 50 + other2 5
    assert.ok(num(aging.body.totals.total) >= num(row.total));
    const summary = await t.http.get(`/api/purchasing/suppliers/${sup}/summary`).set(owner.auth).expect(200);
    assert.equal(summary.body.balanceOwed, '67.0000'); // 50 + 5 + 12
    assert.equal(summary.body.overdue, '12.0000');
    assert.ok(summary.body.bills.length >= 4 && summary.body.payments.length >= 3);
    assert.ok(await trialBalanced());
  });

  it('void: a bill with payments must wait; payment void then bill void reverse the ledger and stock', async () => {
    const p = await newProduct({ costPrice: '0' });
    const b = await bill([{ productId: p.id, quantity: '4', unitCost: '5' }]);
    await t.http.post(`/api/purchasing/bills/${b.id}/post`).set(owner.auth).send({ warehouseId: whB }).expect(200);
    assert.deepEqual(await level(p.id, whB), { qty: 4, avg: 5 });
    const pay = (await t.http.post('/api/purchasing/payments').set(owner.auth).send({ supplierId, bankAccountId: bankId, method: 'CASH', allocations: [{ billId: b.id, amount: '20' }] }).expect(201)).body;
    assert.equal((await t.http.post(`/api/purchasing/bills/${b.id}/void`).set(owner.auth).send({ reason: 'mistake' }).expect(409)).body.code, 'BILL_HAS_PAYMENTS');
    await t.http.post(`/api/purchasing/payments/${pay.id}/void`).set(staff.auth).send({ reason: 'nope' }).expect(403);
    const vp = await t.http.post(`/api/purchasing/payments/${pay.id}/void`).set(owner.auth).send({ reason: 'bounced' }).expect(200);
    assert.equal(vp.body.status, 'VOID');
    assert.equal((await t.http.post(`/api/purchasing/payments/${pay.id}/void`).set(owner.auth).send({ reason: 'again' }).expect(409)).body.code, 'PAYMENT_VOID');
    const reopened = (await t.http.get(`/api/purchasing/bills/${b.id}`).set(owner.auth).expect(200)).body;
    assert.equal(reopened.status, 'OPEN');
    assert.equal(reopened.balanceDue, '20.0000');

    // stock sold elsewhere -> void refused
    await adjust({ warehouseId: whB, direction: 'OUT', reason: 'sold', items: [{ productId: p.id, quantity: '1' }] }).expect(201);
    assert.equal((await t.http.post(`/api/purchasing/bills/${b.id}/void`).set(owner.auth).send({ reason: 'late' }).expect(409)).body.code, 'BILL_STOCK_CONSUMED');
    await adjust({ warehouseId: whB, direction: 'IN', reason: 'found', items: [{ productId: p.id, quantity: '1', unitCost: '5' }] }).expect(201);

    const voided = await t.http.post(`/api/purchasing/bills/${b.id}/void`).set(owner.auth).send({ reason: 'wrong supplier' }).expect(200);
    assert.equal(voided.body.status, 'VOID');
    assert.equal(voided.body.balanceDue, '0.0000');
    const rev = await t.prisma.journalEntry.findFirstOrThrow({ where: { reversalOfId: reopened.journalEntryId }, include: { lines: true } });
    assert.equal(rev.lines.reduce((s, l) => s + num(l.debit), 0), rev.lines.reduce((s, l) => s + num(l.credit), 0));
    assert.deepEqual(await level(p.id, whB), { qty: 0, avg: 5 }, 'received stock returned');
    assert.equal((await t.http.post(`/api/purchasing/bills/${b.id}/void`).set(owner.auth).send({ reason: 'again' }).expect(409)).body.code, 'BILL_VOID');
    assert.equal((await t.http.post('/api/purchasing/payments').set(owner.auth).send({ supplierId, bankAccountId: bankId, method: 'CASH', allocations: [{ billId: b.id, amount: '1' }] }).expect(409)).body.code, 'BILL_NOT_PAYABLE');
    assert.ok(await trialBalanced());
  });

  it('drafts can be edited, voided or deleted; permissions on bill routes', async () => {
    const b = await bill([{ description: 'Draft', quantity: '1', unitCost: '10' }]);
    const edited = await t.http.patch(`/api/purchasing/bills/${b.id}`).set(owner.auth).send({ lines: [{ description: 'Draft v2', quantity: '2', unitCost: '10', taxRateId: taxId }] }).expect(200);
    assert.equal(edited.body.total, '22.0000');
    assert.equal(edited.body.lines.length, 1);
    assert.equal((await t.http.get(`/api/purchasing/bills?q=${edited.body.number}`).set(owner.auth).expect(200)).body.items.length, 1);
    await t.http.post(`/api/purchasing/bills/${b.id}/post`).set(staff.auth).send({}).expect(403);
    await t.http.delete(`/api/purchasing/bills/${b.id}`).set(owner.auth).expect(204);
    await t.http.get(`/api/purchasing/bills/${b.id}`).set(owner.auth).expect(404);
    const d2 = await bill([{ description: 'Draft 2', quantity: '1', unitCost: '1' }]);
    assert.equal((await t.http.post(`/api/purchasing/bills/${d2.id}/void`).set(owner.auth).send({ reason: 'cancelled' }).expect(200)).body.status, 'VOID');
    assert.equal((await t.http.get('/api/purchasing/bills/aging').set(accountant.auth).expect(200)).status, 200);
  });
});

describe('review regressions (inventory / purchasing)', () => {
  const csvHead = 'sku,name,type,trackInventory';

  it('CSV import refuses to turn a stock-tracked product into a service unless it also stops tracking', async () => {
    const p = await newProduct();
    const sku = p.sku;
    const asService = await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: `${csvHead}\n${sku},Renamed,SERVICE,`, updateExisting: true }).expect(200);
    assert.equal(asService.body.validRows, 0, 'a service that keeps tracking inventory is an invalid row');
    assert.ok(asService.body.errors[0].errors.some((m: string) => /Services cannot track inventory/.test(m)));
    await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: `${csvHead}\n${sku},Renamed,SERVICE,`, updateExisting: true, dryRun: false }).expect(422);
    const unchanged = await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(unchanged.type, 'PRODUCT');
    // converting is fine when the row also switches tracking off, and the product stays editable afterwards
    await t.http.post('/api/inventory/products/import').set(owner.auth).send({ csv: `${csvHead}\n${sku},Renamed,SERVICE,false`, updateExisting: true, dryRun: false }).expect(200);
    const converted = await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    assert.deepEqual([converted.type, converted.trackInventory], ['SERVICE', false]);
    await t.http.patch(`/api/inventory/products/${p.id}`).set(owner.auth).send({ name: 'Still editable' }).expect(200);
  });

  it('two concurrent opening-stock documents for the same product and warehouse: only one wins', async () => {
    const p = await newProduct();
    const open = () => t.http.post('/api/inventory/stock/opening').set(owner.auth).send({ warehouseId: whB, idempotencyKey: randomUUID(), items: [{ productId: p.id, quantity: '5', unitCost: '2' }] });
    const results = await Promise.all([open(), open(), open()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409], JSON.stringify(results.map((r) => r.body)));
    assert.deepEqual(await level(p.id, whB), { qty: 5, avg: 2 });
    assert.equal(await t.prisma.stockMovement.count({ where: { organizationId: orgId, productId: p.id, type: 'OPENING' } }), 1);
  });

  it('absurdly large amounts are a 4xx, never a 500', async () => {
    const big = '99999999999999999999';
    await t.http.post('/api/inventory/products').set(owner.auth).send({ sku: `${RUN}-${uid()}`, name: 'Huge', salePrice: big }).expect(400);
    const p = await newProduct();
    const huge = '999999999999999';
    const res = await adjust({ warehouseId: whA, direction: 'IN', reason: 'overflow', items: [{ productId: p.id, quantity: huge, unitCost: huge }] });
    assert.ok(res.status >= 400 && res.status < 500, `adjustment: ${res.status} ${JSON.stringify(res.body)}`);
    const po = await t.http.post('/api/purchasing/orders').set(owner.auth).send({ supplierId, lines: [{ description: 'x', quantity: '999999999999', unitCost: '999999999999' }] });
    assert.ok(po.status >= 400 && po.status < 500, `purchase order: ${po.status} ${JSON.stringify(po.body)}`);
    const bl = await t.http.post('/api/purchasing/bills').set(owner.auth).send({ supplierId, lines: [{ description: 'x', quantity: '999999999999', unitCost: '999999999999' }] });
    assert.ok(bl.status >= 400 && bl.status < 500, `bill: ${bl.status} ${JSON.stringify(bl.body)}`);
    assert.deepEqual(await level(p.id, whA), { qty: 0, avg: 0 }, 'nothing was booked');
  });

  it('voiding a draft bill keeps its notes and appends the void reason', async () => {
    const b = await bill([{ description: 'Draft with notes', quantity: '1', unitCost: '3' }], { notes: 'keep me' });
    const voided = await t.http.post(`/api/purchasing/bills/${b.id}/void`).set(owner.auth).send({ reason: 'typo' }).expect(200);
    assert.equal(voided.body.status, 'VOID');
    assert.match(voided.body.notes, /^keep me\n\[Voided .*: typo\]$/);
  });
});
