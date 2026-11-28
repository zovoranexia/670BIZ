import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { DomainEvents } from '../src/events/domain-events.js';
import { contrastWithWhite } from '../src/organizations/contrast.js';
import { WEBHOOK_EVENTS } from '../src/webhooks/events.js';
import { assertSafeWebhookUrl } from '../src/webhooks/url-guard.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session; // demo org
let admin: Session;
let sales: Session;
let staff: Session;
let accountant: Session;
let superAdmin: Session;
const RUN = `zt${uid()}`; // unique per run: names / codes / keys created by this suite
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);

interface TestUser {
  email: string;
  userId: string;
  membershipId: string;
  session: Session;
}
interface TestOrg extends TestUser {
  orgId: string;
  slug: string;
}

let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
const roleId = async (key: string) => (await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: key as never } })).id;

/** Adds an ACTIVE member with a ready session (direct DB: fast; the invite flow has its own test). */
async function addUser(orgId: string, slug: string, role: string | { roleId: string }, label: string): Promise<TestUser> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: await passwordHash() } });
  const m = await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: typeof role === 'string' ? await roleId(role) : role.roleId, status: 'ACTIVE' } });
  return { email, userId: user.id, membershipId: m.id, session: await login(t, email, PASSWORD, slug) };
}

/** A brand-new tenant with an OWNER (the same technique the isolation test uses). */
async function createOrg(label: string, modules = ['ACCOUNTING', 'SALES', 'CRM', 'PURCHASES', 'SUPPORT']): Promise<TestOrg> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug } });
  await t.prisma.organizationModule.createMany({ data: modules.map((module) => ({ organizationId: org.id, module: module as never })) });
  return { ...(await addUser(org.id, slug, 'OWNER', label)), orgId: org.id, slug };
}

async function inviteTokens(email: string): Promise<string[]> {
  const { QueueService } = await import('../src/queues/queue.service.js');
  const q = t.app.get(QueueService).queue('mail');
  const jobs = await q.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed', 'paused'], 0, 500, false);
  const found = jobs.filter((j) => j?.data?.to === email).map((j) => /accept-invite\?token=([\w-]+)/.exec(String(j.data.text))?.[1]);
  return [...new Set(found.filter((x): x is string => !!x))];
}
const inviteToken = async (email: string): Promise<string> => {
  const [first] = await inviteTokens(email);
  assert.ok(first, `an invitation e-mail with an accept link for ${email} is queued`);
  return first;
};

async function invalidateAccess(orgId: string) {
  const { AccessService } = await import('../src/common/access.service.js');
  t.app.get(AccessService).invalidate(orgId);
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 50));
  }
}

before(async () => {
  t = await boot();
  [owner, admin, sales, staff, accountant, superAdmin] = await Promise.all([
    login(t, DEMO.owner),
    login(t, DEMO.admin),
    login(t, DEMO.sales),
    login(t, DEMO.staff),
    login(t, DEMO.accountant),
    login(t, DEMO.superAdmin),
  ]);
});

after(async () => {
  // Demo-org rows this run created (soft-deleted ones included): leave the shared demo data as we found it.
  try {
    const mine = await t.prisma.contact.findMany({ where: { organizationId: owner.orgId, name: { startsWith: RUN } }, select: { id: true } });
    const ids = mine.map((c) => c.id);
    await t.prisma.interaction.deleteMany({ where: { contactId: { in: ids } } });
    await t.prisma.contact.deleteMany({ where: { id: { in: ids } } });
  } catch {
    /* best effort */
  }
  await t.close();
});

// =============================================================================================================
describe('CRM: contacts (demo org, real roles)', () => {
  let contactId: string;
  const name = `${RUN} Acme Trading`;
  const email = `acme-${RUN}@example.test`;
  const code = `C-${RUN}`;

  it('SALES_CRM creates a contact; STAFF may read but not create / update / delete', async () => {
    const res = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name, email: email.toUpperCase(), phone: '+670 7700 1234', code, tags: ['vip'] }).expect(201);
    contactId = res.body.id;
    assert.equal(res.body.email, email, 'e-mail is normalised to lowercase');
    assert.equal(res.body.isCustomer, true);
    assert.equal(res.body.isSupplier, false);
    assert.equal(res.body.createdById, sales.userId);

    const denied = await t.http.post('/api/crm/contacts').set(staff.auth).send({ name: `${RUN} nope` }).expect(403);
    assert.equal(denied.body.code, 'MISSING_PERMISSION');
    await t.http.patch(`/api/crm/contacts/${contactId}`).set(staff.auth).send({ name: 'x' }).expect(403);
    await t.http.delete(`/api/crm/contacts/${contactId}`).set(staff.auth).expect(403);
    await t.http.get('/api/crm/contacts').set(staff.auth).expect(200);
    const read = await t.http.get(`/api/crm/contacts/${contactId}`).set(staff.auth).expect(200);
    assert.equal(read.body.contact.name, name);
    assert.equal(read.body.invoices, null, 'STAFF cannot read invoices, so the 360 view hides billing data');
    assert.equal(read.body.balance, null);
    assert.equal(read.body.interactions, null);
    await t.http.get('/api/crm/contacts').expect(401);
  });

  it('validates input and enforces unique codes', async () => {
    const bad = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} bad`, email: 'not-an-email' }).expect(400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} neither`, isCustomer: false, isSupplier: false }).expect(400);
    const dup = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} dup`, code }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE');
    const badOwner = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} owner`, ownerId: 'nobody' }).expect(400);
    assert.equal(badOwner.body.code, 'INVALID_OWNER');
  });

  it('searches by name / e-mail / code / phone, filters, paginates and excludes soft-deleted rows', async () => {
    const find = async (qs: string) => (await t.http.get(`/api/crm/contacts?${qs}`).set(sales.auth).expect(200)).body;
    for (const q of [RUN, `acme-${RUN}`, code.toLowerCase(), '7700 1234']) {
      const r = await find(`q=${encodeURIComponent(q)}&pageSize=100`);
      assert.ok(r.items.some((c: { id: string }) => c.id === contactId), `search "${q}" finds the contact`);
    }
    assert.equal((await find(`q=${RUN}&isSupplier=true`)).meta.total, 0);
    assert.equal((await find(`q=${RUN}&isCustomer=false`)).meta.total, 0);
    assert.equal((await find(`q=${RUN}&status=BLOCKED`)).meta.total, 0);
    assert.equal((await find(`q=${RUN}&isCustomer=true&status=ACTIVE`)).meta.total, 1);

    await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} Second`, email: `second-${RUN}@example.test` }).expect(201);
    const p1 = await find(`q=${RUN}&pageSize=1&page=1`);
    assert.equal(p1.items.length, 1);
    assert.equal(p1.meta.total, 2);
    assert.equal(p1.meta.totalPages, 2);
    const p2 = await find(`q=${RUN}&pageSize=1&page=2`);
    assert.notEqual(p2.items[0].id, p1.items[0].id);
  });

  it('updates, then soft-deletes (row kept with deletedAt, hidden everywhere)', async () => {
    const upd = await t.http.patch(`/api/crm/contacts/${contactId}`).set(sales.auth).send({ name: `${RUN} Acme Renamed`, status: 'INACTIVE', tags: ['vip', 'wholesale'] }).expect(200);
    assert.equal(upd.body.name, `${RUN} Acme Renamed`);
    assert.equal(upd.body.status, 'INACTIVE');
    assert.equal(upd.body.email, email, 'omitted fields are untouched');

    await t.http.delete(`/api/crm/contacts/${contactId}`).set(sales.auth).expect(204);
    await t.http.get(`/api/crm/contacts/${contactId}`).set(sales.auth).expect(404);
    await t.http.patch(`/api/crm/contacts/${contactId}`).set(sales.auth).send({ name: 'x' }).expect(404);
    const list = await t.http.get(`/api/crm/contacts?q=${RUN}%20Acme&pageSize=100`).set(sales.auth).expect(200);
    assert.ok(!list.body.items.some((c: { id: string }) => c.id === contactId));
    const row = await t.prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    assert.ok(row.deletedAt, 'soft delete keeps the row');
  });

  it('supplier-only contacts need supplier:* permissions (contact:* is not enough, and vice versa)', async () => {
    // SALES_CRM: contact:* but no supplier:*
    const noSupplier = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} Beans Supply`, isCustomer: false, isSupplier: true }).expect(403);
    assert.equal(noSupplier.body.code, 'MISSING_PERMISSION');
    assert.match(noSupplier.body.message, /supplier:create/);
    await t.http.get('/api/crm/suppliers').set(sales.auth).expect(403);

    // ACCOUNTANT: supplier:* but only contact:read/export
    const sup = await t.http.post('/api/crm/suppliers').set(accountant.auth).send({ name: `${RUN} Beans Supply`, email: `beans-${RUN}@example.test` }).expect(201);
    assert.equal(sup.body.isSupplier, true);
    assert.equal(sup.body.isCustomer, false, 'POST /crm/suppliers creates a supplier-only contact');
    const customerByAccountant = await t.http.post('/api/crm/contacts').set(accountant.auth).send({ name: `${RUN} cust` }).expect(403);
    assert.equal(customerByAccountant.body.code, 'MISSING_PERMISSION');
    await t.http.post('/api/crm/contacts').set(accountant.auth).send({ name: `${RUN} Via Contacts`, isCustomer: false, isSupplier: true }).expect(403); // route key contact:create

    // a SALES user can neither see nor touch it through the contacts routes
    await t.http.get(`/api/crm/contacts/${sup.body.id}`).set(sales.auth).expect(403);
    await t.http.patch(`/api/crm/contacts/${sup.body.id}`).set(sales.auth).send({ name: 'hijack' }).expect(403);
    await t.http.delete(`/api/crm/contacts/${sup.body.id}`).set(sales.auth).expect(403);
    const hidden = await t.http.get(`/api/crm/contacts?q=${RUN}%20Beans&pageSize=100`).set(sales.auth).expect(200);
    assert.equal(hidden.body.items.length, 0, 'supplier-only rows are filtered out for callers without supplier:read');

    // the accountant sees it as a supplier, and in the contact list (they hold supplier:read)
    const profile = await t.http.get(`/api/crm/suppliers/${sup.body.id}`).set(accountant.auth).expect(200);
    assert.equal(profile.body.contact.name, `${RUN} Beans Supply`);
    assert.equal(profile.body.balance, '0.0000');
    const list = await t.http.get(`/api/crm/suppliers?q=${RUN}%20Beans`).set(accountant.auth).expect(200);
    assert.equal(list.body.meta.total, 1);
    await t.http.patch(`/api/crm/suppliers/${sup.body.id}`).set(accountant.auth).send({ phone: '+670 111' }).expect(200);
    // a customer-only contact is not a supplier
    const cust = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} Customer Only` }).expect(201);
    await t.http.get(`/api/crm/suppliers/${cust.body.id}`).set(accountant.auth).expect(404);

    // a mixed customer+supplier contact only needs contact:*
    const mixed = await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} Mixed`, isCustomer: true, isSupplier: true }).expect(201);
    assert.equal(mixed.body.isSupplier, true);
    // flipping a customer into a supplier-only contact requires supplier:update too
    await t.http.patch(`/api/crm/contacts/${cust.body.id}`).set(sales.auth).send({ isCustomer: false, isSupplier: true }).expect(403);

    await t.http.delete(`/api/crm/suppliers/${sup.body.id}`).set(accountant.auth).expect(204);
    await t.http.get(`/api/crm/suppliers/${sup.body.id}`).set(accountant.auth).expect(404);
  });
});

// =============================================================================================================
describe('CRM: 360 profile, addresses, groups, interactions (fresh org)', () => {
  let org: TestOrg;
  let contactId: string;
  let companyId: string;

  before(async () => {
    org = await createOrg('p360');
    companyId = (await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} Parent Co`, type: 'COMPANY' }).expect(201)).body.id;
    contactId = (await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} Jane Doe`, type: 'PERSON', companyId, email: `jane-${RUN}@example.test`, jobTitle: 'Buyer' }).expect(201)).body.id;
  });

  it('returns a 360 view: addresses, company / people, group, last 20 interactions, invoices, open tickets, balance', async () => {
    const group = await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `Gold ${RUN}`, discountPercent: '7.5' }).expect(201);
    await t.http.patch(`/api/crm/contacts/${contactId}`).set(org.session.auth).send({ customerGroupId: group.body.id }).expect(200);
    await t.http.post(`/api/crm/contacts/${contactId}/addresses`).set(org.session.auth).send({ line1: '1 Rua Dili', city: 'Dili', country: 'tl', isDefault: true }).expect(201);

    // 22 interactions: only the newest 20 come back
    const base = Date.now() - 3_600_000;
    await t.prisma.interaction.createMany({ data: Array.from({ length: 22 }, (_, i) => ({ organizationId: org.orgId, contactId, type: 'NOTE' as const, subject: `n${i}`, occurredAt: new Date(base + i * 1000) })) });
    // invoices: SENT + PARTIALLY_PAID count towards the balance; DRAFT / PAID / VOID do not
    const inv = (status: string, balance: string, n: string) =>
      t.prisma.invoice.create({ data: { organizationId: org.orgId, number: `INV-${RUN}-${n}`, contactId, status: status as never, issueDate: new Date(), dueDate: new Date(), currencyCode: 'USD', total: '1000', balanceDue: balance } });
    await inv('SENT', '150.5000', '1');
    await inv('PARTIALLY_PAID', '49.5000', '2');
    await inv('DRAFT', '999', '3');
    await inv('PAID', '0', '4');
    await inv('VOID', '20', '5');
    await t.prisma.ticket.create({ data: { organizationId: org.orgId, number: `TCK-${RUN}-1`, subject: 'Printer jam', contactId, status: 'OPEN' } });
    await t.prisma.ticket.create({ data: { organizationId: org.orgId, number: `TCK-${RUN}-2`, subject: 'Solved', contactId, status: 'RESOLVED' } });
    // data of another contact must not leak in
    await t.prisma.invoice.create({ data: { organizationId: org.orgId, number: `INV-${RUN}-6`, contactId: companyId, status: 'SENT', issueDate: new Date(), dueDate: new Date(), currencyCode: 'USD', total: '5', balanceDue: '5' } });

    const res = await t.http.get(`/api/crm/contacts/${contactId}`).set(org.session.auth).expect(200);
    assert.equal(res.body.contact.customerGroup.name, `Gold ${RUN}`);
    assert.equal(res.body.contact.company.id, companyId);
    assert.equal(res.body.contact.addresses.length, 1);
    assert.equal(res.body.contact.addresses[0].country, 'TL');
    assert.equal(res.body.interactions.length, 20);
    assert.equal(res.body.interactions[0].subject, 'n21', 'newest first');
    assert.equal(res.body.invoices.length, 5);
    assert.deepEqual(res.body.openTickets.map((x: { subject: string }) => x.subject), ['Printer jam']);
    assert.equal(res.body.balance, '200.0000');
    assert.deepEqual(res.body.balanceByCurrency, { USD: '200.0000' });

    const parent = await t.http.get(`/api/crm/contacts/${companyId}`).set(org.session.auth).expect(200);
    assert.deepEqual(parent.body.contact.people.map((p: { id: string }) => p.id), [contactId]);
    assert.equal(parent.body.balance, '5.0000');
  });

  it('address CRUD keeps exactly one default per type', async () => {
    const a2 = await t.http.post(`/api/crm/contacts/${contactId}/addresses`).set(org.session.auth).send({ line1: '2 Rua Baucau', type: 'BILLING', isDefault: true }).expect(201);
    let list = (await t.http.get(`/api/crm/contacts/${contactId}/addresses`).set(org.session.auth).expect(200)).body;
    assert.equal(list.length, 2);
    assert.equal(list.filter((a: { isDefault: boolean }) => a.isDefault).length, 1, 'the new default replaced the old one');
    assert.equal(list[0].id, a2.body.id);
    const patched = await t.http.patch(`/api/crm/contacts/${contactId}/addresses/${a2.body.id}`).set(org.session.auth).send({ line1: '2B Rua Baucau', city: 'Baucau' }).expect(200);
    assert.equal(patched.body.city, 'Baucau');
    await t.http.delete(`/api/crm/contacts/${contactId}/addresses/${a2.body.id}`).set(org.session.auth).expect(204);
    await t.http.delete(`/api/crm/contacts/${contactId}/addresses/${a2.body.id}`).set(org.session.auth).expect(404);
    list = (await t.http.get(`/api/crm/contacts/${contactId}/addresses`).set(org.session.auth).expect(200)).body;
    assert.equal(list.length, 1);
  });

  it('customer groups: CRUD, filter by group, cannot delete a group that has contacts', async () => {
    const groups = (await t.http.get('/api/crm/customer-groups').set(org.session.auth).expect(200)).body;
    const gold = groups.find((g: { name: string }) => g.name === `Gold ${RUN}`);
    assert.equal(gold._count.contacts, 1);
    assert.equal(gold.discountPercent, '7.5');
    await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `Gold ${RUN}` }).expect(409);
    await t.http.patch(`/api/crm/customer-groups/${gold.id}`).set(org.session.auth).send({ discountPercent: '10' }).expect(200);
    const kept = await t.http.patch(`/api/crm/customer-groups/${gold.id}`).set(org.session.auth).send({ description: 'Top accounts' }).expect(200);
    assert.equal(kept.body.discountPercent, '10', 'a partial update never resets omitted fields');
    const filtered = await t.http.get(`/api/crm/contacts?groupId=${gold.id}`).set(org.session.auth).expect(200);
    assert.deepEqual(filtered.body.items.map((c: { id: string }) => c.id), [contactId]);
    const inUse = await t.http.delete(`/api/crm/customer-groups/${gold.id}`).set(org.session.auth).expect(409);
    assert.equal(inUse.body.code, 'GROUP_IN_USE');
    const tmp = await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `Tmp ${RUN}` }).expect(201);
    await t.http.delete(`/api/crm/customer-groups/${tmp.body.id}`).set(org.session.auth).expect(204);
    // SALES_CRM manages groups, STAFF cannot (STAFF has no customer_group permission at all)
    await t.http.get('/api/crm/customer-groups').set(staff.auth).expect(403);
  });

  it('interactions: create / list for a contact or a lead; one of them is required', async () => {
    const stage = (await t.http.post('/api/crm/lead-stages').set(org.session.auth).send({ name: `S ${RUN}` }).expect(201)).body;
    const lead = (await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: `${RUN} Lead`, stageId: stage.id }).expect(201)).body;
    const c = await t.http.post('/api/crm/interactions').set(org.session.auth).send({ contactId, type: 'CALL', subject: 'Intro', durationMinutes: 15 }).expect(201);
    assert.equal(c.body.createdById, org.userId);
    await t.http.post('/api/crm/interactions').set(org.session.auth).send({ leadId: lead.id, type: 'EMAIL', subject: 'Proposal' }).expect(201);
    await t.http.post('/api/crm/interactions').set(org.session.auth).send({ type: 'NOTE', body: 'orphan' }).expect(400);
    await t.http.post('/api/crm/interactions').set(org.session.auth).send({ contactId: 'missing', type: 'NOTE' }).expect(404);
    const forContact = await t.http.get(`/api/crm/interactions?contactId=${contactId}&type=CALL`).set(org.session.auth).expect(200);
    assert.equal(forContact.body.meta.total, 1);
    const forLead = await t.http.get(`/api/crm/interactions?leadId=${lead.id}`).set(org.session.auth).expect(200);
    assert.equal(forLead.body.items[0].subject, 'Proposal');
    await t.http.get('/api/crm/interactions').set(org.session.auth).expect(400);
    // role gate: STAFF has no interaction permissions
    await t.http.get(`/api/crm/interactions?contactId=${contactId}`).set(staff.auth).expect(403);
  });
});

// =============================================================================================================
describe('CRM: custom fields', () => {
  let org: TestOrg;
  const tier = `tier_${RUN}`;
  const since = `since_${RUN}`;
  const score = `score_${RUN}`;
  const tags = `tags_${RUN}`;
  const vip = `vip_${RUN}`;
  const site = `site_${RUN}`;
  const mail = `mail_${RUN}`;
  let tierDefId: string;

  before(async () => {
    org = await createOrg('cf');
  });

  it('definitions CRUD (custom_field:manage); SALES_CRM can only read', async () => {
    const def = (body: object) => t.http.post('/api/crm/custom-fields').set(org.session.auth).send(body);
    tierDefId = (await def({ key: tier, label: 'Tier', type: 'SELECT', options: ['gold', 'silver'], isRequired: true }).expect(201)).body.id;
    await def({ key: since, label: 'Customer since', type: 'DATE' }).expect(201);
    await def({ key: score, label: 'Score', type: 'NUMBER' }).expect(201);
    await def({ key: tags, label: 'Interests', type: 'MULTI_SELECT', options: ['a', 'b', 'c'] }).expect(201);
    await def({ key: vip, label: 'VIP', type: 'BOOLEAN' }).expect(201);
    await def({ key: site, label: 'Site', type: 'URL' }).expect(201);
    await def({ key: mail, label: 'Billing mail', type: 'EMAIL' }).expect(201);
    await def({ key: tier, label: 'dup', type: 'TEXT' }).expect(409);
    await def({ key: 'Bad-Key', label: 'x', type: 'TEXT' }).expect(400);
    await def({ key: `sel_${RUN}`, label: 'x', type: 'SELECT' }).expect(400); // SELECT needs options
    const list = await t.http.get('/api/crm/custom-fields?entityType=CONTACT').set(org.session.auth).expect(200);
    assert.equal(list.body.length, 7);
    await t.http.post('/api/crm/custom-fields').set(sales.auth).send({ key: `nope_${RUN}`, label: 'x', type: 'TEXT' }).expect(403);
    await t.http.get('/api/crm/custom-fields').set(sales.auth).expect(200);
    await t.http.patch(`/api/crm/custom-fields/${tierDefId}`).set(org.session.auth).send({ label: 'Customer tier', options: ['gold', 'silver', 'bronze'] }).expect(200);
  });

  it('validates Contact.customFields on write: required, types, options, unknown keys', async () => {
    const post = (customFields: object, extra = {}) => t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} CF`, customFields, ...extra });
    const detail = (res: { body: { code: string; details: { path: string }[] } }) => res.body.details.map((d) => d.path).sort();

    const missing = await post({}).expect(400);
    assert.equal(missing.body.code, 'CUSTOM_FIELD_INVALID');
    assert.deepEqual(detail(missing), [`customFields.${tier}`]);

    const bad = await post({ [tier]: 'platinum', [since]: '31/12/2026', [score]: 'ten', [tags]: ['a', 'z'], [vip]: 'yes', [site]: 'javascript:alert(1)', [mail]: 'nope', unknown_key: 1 }).expect(400);
    assert.deepEqual(detail(bad), [`customFields.${mail}`, `customFields.${score}`, `customFields.${since}`, `customFields.${site}`, `customFields.${tags}`, `customFields.${tier}`, `customFields.${vip}`, 'customFields.unknown_key'].sort());

    const good = await post({ [tier]: 'bronze', [since]: '2026-01-31', [score]: 9.5, [tags]: ['a', 'c'], [vip]: true, [site]: 'https://example.test', [mail]: 'billing@example.test' }).expect(201);
    assert.equal(good.body.customFields[tier], 'bronze');
    assert.equal(good.body.customFields[score], 9.5);

    // update: only validated when customFields is sent; the full object must still satisfy `required`
    await t.http.patch(`/api/crm/contacts/${good.body.id}`).set(org.session.auth).send({ phone: '123456' }).expect(200);
    await t.http.patch(`/api/crm/contacts/${good.body.id}`).set(org.session.auth).send({ customFields: { [score]: 'x', [tier]: 'gold' } }).expect(400);
    await t.http.patch(`/api/crm/contacts/${good.body.id}`).set(org.session.auth).send({ customFields: { [score]: 1 } }).expect(400); // tier missing
    const upd = await t.http.patch(`/api/crm/contacts/${good.body.id}`).set(org.session.auth).send({ customFields: { [tier]: 'gold', [score]: 1 } }).expect(200);
    assert.deepEqual(upd.body.customFields, { [tier]: 'gold', [score]: 1 });
  });

  it('inactive definitions are not enforced; LEAD definitions validate leads', async () => {
    await t.http.patch(`/api/crm/custom-fields/${tierDefId}`).set(org.session.auth).send({ isActive: false }).expect(200);
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} CF2` }).expect(201);
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} CF3`, customFields: { [tier]: 'gold' } }).expect(400); // inactive => unknown

    const leadKey = `budget_${RUN}`;
    await t.http.post('/api/crm/custom-fields').set(org.session.auth).send({ entityType: 'LEAD', key: leadKey, label: 'Budget', type: 'NUMBER', isRequired: true }).expect(201);
    const stage = (await t.http.post('/api/crm/lead-stages').set(org.session.auth).send({ name: `New ${RUN}` }).expect(201)).body;
    await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: 'L1', stageId: stage.id }).expect(400);
    await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: 'L1', stageId: stage.id, customFields: { [leadKey]: 5000 } }).expect(201);
    const defs = (await t.http.get('/api/crm/custom-fields').set(org.session.auth).expect(200)).body;
    await t.http.delete(`/api/crm/custom-fields/${defs.find((d: { key: string }) => d.key === leadKey).id}`).set(org.session.auth).expect(204);
    await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: 'L2', stageId: stage.id }).expect(201);
  });
});

// =============================================================================================================
describe('CRM: leads pipeline (fresh org)', () => {
  let org: TestOrg;
  type Stage = { id: string; probability: number };
  let a: Stage;
  let b: Stage;
  let won: Stage;
  let lost: Stage;
  const leads: Record<string, { id: string; status: string }> = {};
  const post = (path: string, body: object) => t.http.post(path).set(org.session.auth).send(body);
  const pipeline = async () => (await t.http.get('/api/crm/pipeline').set(org.session.auth).expect(200)).body;
  type Row = { stageId: string; count: number; totalValue: string; weightedValue: string; probability: number };
  const row = (p: { stages: Row[] }, id: string): Row => p.stages.find((s) => s.stageId === id)!;

  before(async () => {
    org = await createOrg('pipe');
  });

  it('stages CRUD with ordering', async () => {
    a = (await post('/api/crm/lead-stages', { name: 'Qualified', probability: 20 }).expect(201)).body;
    b = (await post('/api/crm/lead-stages', { name: 'Proposal', probability: 50 }).expect(201)).body;
    won = (await post('/api/crm/lead-stages', { name: 'Won', type: 'WON', probability: 10 }).expect(201)).body;
    lost = (await post('/api/crm/lead-stages', { name: 'Lost', type: 'LOST', probability: 30 }).expect(201)).body;
    assert.equal(won.probability, 100, 'WON stages always weigh 100%');
    assert.equal(lost.probability, 0, 'LOST stages always weigh 0%');
    await post('/api/crm/lead-stages', { name: 'Proposal' }).expect(409);
    const list = (await t.http.get('/api/crm/lead-stages').set(org.session.auth).expect(200)).body;
    assert.deepEqual(list.map((s: { name: string }) => s.name), ['Qualified', 'Proposal', 'Won', 'Lost'], 'ordered by sortOrder');
    await t.http.patch(`/api/crm/lead-stages/${b.id}`).set(org.session.auth).send({ sortOrder: 0 }).expect(200);
    assert.equal((await t.http.get('/api/crm/lead-stages').set(org.session.auth).expect(200)).body[0].name, 'Proposal');
    const back = await t.http.patch(`/api/crm/lead-stages/${b.id}`).set(org.session.auth).send({ sortOrder: 1 }).expect(200);
    assert.equal(back.body.probability, 50, 'a partial update never resets omitted fields');
    assert.equal(back.body.type, 'OPEN');
    const tmp = (await post('/api/crm/lead-stages', { name: 'Tmp' }).expect(201)).body;
    await t.http.delete(`/api/crm/lead-stages/${tmp.id}`).set(org.session.auth).expect(204);
  });

  it('creates leads with filters (stage, owner, status, q); STAFF has no lead access', async () => {
    const mk = async (key: string, body: object) => (leads[key] = (await post('/api/crm/leads', body).expect(201)).body);
    await mk('l1', { name: 'Joao One', company: 'Same Hotel', email: `one-${RUN}@convert.example`, stageId: a.id, expectedValue: '1000', ownerId: org.userId });
    await mk('l2', { name: 'Lina Two', company: 'Suai Fish', stageId: a.id, expectedValue: '500.25' });
    await mk('l3', { name: 'Tomas Three', email: `three-${RUN}@convert.example`, stageId: b.id, expectedValue: '2000', expectedCloseDate: '2027-03-01' });
    assert.equal(leads.l1!.status, 'OPEN');
    await post('/api/crm/leads', { name: 'Bad Stage', stageId: won.id }).expect(400);
    await post('/api/crm/leads', { name: 'Missing Stage', stageId: 'nope' }).expect(400);
    await post('/api/crm/leads', { name: 'Bad Owner', stageId: a.id, ownerId: 'nobody' }).expect(400);

    const q = async (qs: string) => (await t.http.get(`/api/crm/leads?${qs}`).set(org.session.auth).expect(200)).body;
    assert.equal((await q(`stageId=${a.id}`)).meta.total, 2);
    assert.equal((await q(`ownerId=${org.userId}`)).meta.total, 1);
    assert.equal((await q('status=LOST')).meta.total, 0);
    assert.equal((await q('q=suai')).items[0].id, leads.l2!.id);
    assert.equal((await q('q=hotel')).items[0].id, leads.l1!.id);
    assert.equal((await q(`q=three-${RUN}`)).items[0].id, leads.l3!.id);
    const one = (await t.http.get(`/api/crm/leads/${leads.l3!.id}`).set(org.session.auth).expect(200)).body;
    assert.equal(one.expectedCloseDate.slice(0, 10), '2027-03-01');

    await t.http.get('/api/crm/leads').set(staff.auth).expect(403);
    await t.http.post(`/api/crm/leads/${leads.l1!.id}/convert`).set(staff.auth).send({}).expect(403);
    await t.http.patch(`/api/crm/leads/${leads.l1!.id}`).set(org.session.auth).send({ score: 80, tags: ['hot'] }).expect(200);
  });

  it('pipeline summary: per-stage count, sum(expectedValue) and probability-weighted value (exact decimals)', async () => {
    let p = await pipeline();
    assert.equal(row(p, a.id).count, 2);
    assert.equal(row(p, a.id).totalValue, '1500.2500');
    assert.equal(row(p, a.id).weightedValue, '300.0500'); // 1500.25 x 20%
    assert.equal(row(p, b.id).totalValue, '2000.0000');
    assert.equal(row(p, b.id).weightedValue, '1000.0000');
    assert.equal(p.totals.count, 3);
    assert.equal(p.totals.totalValue, '3500.2500');
    assert.equal(p.totals.weightedValue, '1300.0500');

    // move l2: Qualified -> Proposal
    const moved = await post(`/api/crm/leads/${leads.l2!.id}/move`, { stageId: b.id }).expect(200);
    assert.equal(moved.body.stage.name, 'Proposal');
    assert.equal(moved.body.status, 'OPEN');
    p = await pipeline();
    assert.equal(row(p, a.id).totalValue, '1000.0000');
    assert.equal(row(p, a.id).weightedValue, '200.0000');
    assert.equal(row(p, b.id).count, 2);
    assert.equal(row(p, b.id).totalValue, '2500.2500');
    assert.equal(row(p, b.id).weightedValue, '1250.1250');
  });

  it('WON / LOST stages set the lead status; mark-lost records a reason; a lost lead cannot be converted', async () => {
    const w = await post(`/api/crm/leads/${leads.l1!.id}/move`, { stageId: won.id }).expect(200);
    assert.equal(w.body.status, 'CONVERTED');
    assert.ok(w.body.convertedAt);
    const l = await post(`/api/crm/leads/${leads.l3!.id}/move`, { stageId: lost.id }).expect(200);
    assert.equal(l.body.status, 'LOST');
    assert.ok(l.body.lostReason);
    // back to an open stage re-opens it
    const reopened = await post(`/api/crm/leads/${leads.l3!.id}/move`, { stageId: b.id }).expect(200);
    assert.equal(reopened.body.status, 'OPEN');
    assert.equal(reopened.body.lostReason, null);

    const lostRes = await post(`/api/crm/leads/${leads.l3!.id}/lost`, { reason: 'Budget cut' }).expect(200);
    assert.equal(lostRes.body.status, 'LOST');
    assert.equal(lostRes.body.lostReason, 'Budget cut');
    assert.equal(lostRes.body.stage.id, lost.id, 'moved to the LOST stage');
    await post(`/api/crm/leads/${leads.l3!.id}/lost`, {}).expect(400); // reason is required
    const conv = await post(`/api/crm/leads/${leads.l3!.id}/convert`, {}).expect(409);
    assert.equal(conv.body.code, 'LEAD_LOST');

    const p = await pipeline();
    assert.equal(row(p, won.id).totalValue, '1000.0000');
    assert.equal(row(p, won.id).weightedValue, '1000.0000');
    assert.equal(row(p, lost.id).count, 1);
    assert.equal(row(p, lost.id).totalValue, '2000.0000');
    assert.equal(row(p, lost.id).weightedValue, '0.0000', 'lost leads weigh nothing');
    assert.equal(row(p, b.id).weightedValue, '250.1250'); // only l2 (500.25 x 50%) remains
  });

  it('converts a lead in one transaction: contact + CONVERTED + interaction note, emits lead.converted after commit', async () => {
    const events: { organizationId: string; leadId: string; contactId: string }[] = [];
    t.app.get(DomainEvents).on('lead.converted', (e) => void events.push(e));

    const res = await post(`/api/crm/leads/${leads.l1!.id}/convert`, { note: 'Signed LOI' }).expect(200);
    assert.equal(res.body.linkedExisting, false);
    assert.equal(res.body.lead.status, 'CONVERTED');
    assert.equal(res.body.lead.convertedContactId, res.body.contact.id);
    assert.ok(res.body.lead.convertedAt);
    assert.equal(res.body.contact.name, 'Same Hotel');
    assert.equal(res.body.contact.type, 'COMPANY');
    assert.equal(res.body.contact.email, `one-${RUN}@convert.example`);
    assert.deepEqual(events, [{ organizationId: org.orgId, leadId: leads.l1!.id, contactId: res.body.contact.id }]);

    const notes = await t.prisma.interaction.findMany({ where: { organizationId: org.orgId, contactId: res.body.contact.id } });
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.type, 'NOTE');
    assert.equal(notes[0]!.leadId, leads.l1!.id);
    assert.match(notes[0]!.body ?? '', /Signed LOI/);

    const again = await post(`/api/crm/leads/${leads.l1!.id}/convert`, {}).expect(409);
    assert.equal(again.body.code, 'ALREADY_CONVERTED');
    assert.equal(events.length, 1, 'no event for a rejected conversion');
    await t.http.delete(`/api/crm/leads/${leads.l1!.id}`).set(org.session.auth).expect(409); // converted leads are history
    await t.http.post(`/api/crm/leads/${leads.l1!.id}/move`).set(org.session.auth).send({ stageId: a.id }).expect(409);
  });

  it('links an existing contact (by e-mail, case-insensitive, or by id) instead of duplicating it', async () => {
    const existing = (await post('/api/crm/contacts', { name: `${RUN} Existing`, email: `known-${RUN}@example.test` }).expect(201)).body;
    const l4 = (await post('/api/crm/leads', { name: 'Known Person', email: `KNOWN-${RUN}@example.test`, stageId: a.id }).expect(201)).body;
    const res = await post(`/api/crm/leads/${l4.id}/convert`, {}).expect(200);
    assert.equal(res.body.linkedExisting, true);
    assert.equal(res.body.contact.id, existing.id);
    assert.equal(await t.prisma.contact.count({ where: { organizationId: org.orgId, email: `known-${RUN}@example.test` } }), 1);

    const l5 = (await post('/api/crm/leads', { name: 'By Id', stageId: a.id }).expect(201)).body;
    const byId = await post(`/api/crm/leads/${l5.id}/convert`, { contactId: existing.id }).expect(200);
    assert.equal(byId.body.contact.id, existing.id);
    const l6 = (await post('/api/crm/leads', { name: 'Bad Id', stageId: a.id }).expect(201)).body;
    await post(`/api/crm/leads/${l6.id}/convert`, { contactId: 'missing' }).expect(400);

    // an unconverted lead can be deleted (with its interactions); a stage with leads cannot
    await post('/api/crm/interactions', { leadId: l6.id, type: 'NOTE', body: 'x' }).expect(201);
    await t.http.delete(`/api/crm/leads/${l6.id}`).set(org.session.auth).expect(204);
    await t.http.get(`/api/crm/leads/${l6.id}`).set(org.session.auth).expect(404);
    assert.equal((await t.http.delete(`/api/crm/lead-stages/${b.id}`).set(org.session.auth).expect(409)).body.code, 'STAGE_IN_USE');
  });
});

// =============================================================================================================
describe('tenant isolation (CRM and organization data)', () => {
  let other: TestOrg;
  let demoContact: string;
  let demoLead: string;
  let otherContact: string;

  before(async () => {
    other = await createOrg('iso2');
    demoContact = (await t.http.post('/api/crm/contacts').set(sales.auth).send({ name: `${RUN} Demo Private`, email: `private-${RUN}@example.test` }).expect(201)).body.id;
    demoLead = (await t.prisma.lead.findFirstOrThrow({ where: { organizationId: owner.orgId } })).id;
    otherContact = (await t.http.post('/api/crm/contacts').set(other.session.auth).send({ name: `${RUN} Other Private` }).expect(201)).body.id;
  });

  it("another organization cannot see or touch this tenant's contacts, leads, stages or interactions", async () => {
    const o = other.session.auth;
    await t.http.get(`/api/crm/contacts/${demoContact}`).set(o).expect(404);
    await t.http.patch(`/api/crm/contacts/${demoContact}`).set(o).send({ name: 'pwned' }).expect(404);
    await t.http.delete(`/api/crm/contacts/${demoContact}`).set(o).expect(404);
    await t.http.get(`/api/crm/contacts/${demoContact}/addresses`).set(o).expect(404);
    await t.http.post(`/api/crm/contacts/${demoContact}/addresses`).set(o).send({ line1: 'x' }).expect(404);
    const list = await t.http.get(`/api/crm/contacts?q=${RUN}&pageSize=100`).set(o).expect(200);
    assert.deepEqual(list.body.items.map((c: { id: string }) => c.id), [otherContact]);

    await t.http.get(`/api/crm/leads/${demoLead}`).set(o).expect(404);
    await t.http.post(`/api/crm/leads/${demoLead}/convert`).set(o).send({}).expect(404);
    await t.http.post(`/api/crm/leads/${demoLead}/lost`).set(o).send({ reason: 'x' }).expect(404);
    assert.equal((await t.http.get('/api/crm/leads').set(o).expect(200)).body.meta.total, 0);
    assert.equal((await t.http.get('/api/crm/pipeline').set(o).expect(200)).body.stages.length, 0);

    const demoStage = (await t.prisma.leadStage.findFirstOrThrow({ where: { organizationId: owner.orgId } })).id;
    await t.http.post('/api/crm/leads').set(o).send({ name: 'x', stageId: demoStage }).expect(400);
    await t.http.post(`/api/crm/leads/${demoLead}/move`).set(o).send({ stageId: demoStage }).expect(404);
    await t.http.patch(`/api/crm/lead-stages/${demoStage}`).set(o).send({ name: 'pwned' }).expect(404);
    await t.http.post('/api/crm/interactions').set(o).send({ contactId: demoContact, type: 'NOTE' }).expect(404);
    await t.http.post('/api/crm/contacts').set(o).send({ name: 'x', companyId: demoContact }).expect(400);
    const demoGroup = await t.prisma.customerGroup.findFirstOrThrow({ where: { organizationId: owner.orgId } });
    await t.http.post('/api/crm/contacts').set(o).send({ name: 'x', customerGroupId: demoGroup.id }).expect(400);
    await t.http.delete(`/api/crm/customer-groups/${demoGroup.id}`).set(o).expect(404);

    // and the reverse direction
    await t.http.get(`/api/crm/contacts/${otherContact}`).set(sales.auth).expect(404);
    assert.equal((await t.prisma.contact.findUniqueOrThrow({ where: { id: demoContact } })).name, `${RUN} Demo Private`);
  });

  it('org-level data is isolated: profile, members, roles, keys, webhooks, logs', async () => {
    const o = other.session.auth;
    assert.equal((await t.http.get('/api/organization').set(o).expect(200)).body.id, other.orgId);
    const members = (await t.http.get('/api/members').set(o).expect(200)).body;
    assert.deepEqual(members.items.map((m: { userId: string }) => m.userId), [other.userId]);
    const roles = (await t.http.get('/api/roles').set(o).expect(200)).body;
    assert.ok(roles.every((r: { organizationId: string | null }) => r.organizationId === null || r.organizationId === other.orgId));
    assert.equal((await t.http.get('/api/api-keys').set(o).expect(200)).body.length, 0);
    assert.equal((await t.http.get('/api/webhooks').set(o).expect(200)).body.length, 0);
    const acts = (await t.http.get('/api/logs/activity?pageSize=100').set(o).expect(200)).body;
    assert.ok(acts.items.every((a: { organizationId: string }) => a.organizationId === other.orgId));

    // the owner's endpoint / key / member / role ids do not resolve in another tenant
    const ep = (await t.http.post('/api/webhooks').set(owner.auth).send({ url: 'http://127.0.0.1:9/iso', events: ['*'] }).expect(201)).body;
    const key = (await t.http.post('/api/api-keys').set(owner.auth).send({ name: `${RUN} iso`, scopes: ['contact:read'] }).expect(201)).body;
    const demoMember = (await t.prisma.membership.findFirstOrThrow({ where: { organizationId: owner.orgId, userId: sales.userId } })).id;
    await t.http.get(`/api/webhooks/${ep.id}`).set(o).expect(404);
    await t.http.patch(`/api/webhooks/${ep.id}`).set(o).send({ isActive: false }).expect(404);
    await t.http.delete(`/api/webhooks/${ep.id}`).set(o).expect(404);
    await t.http.post(`/api/webhooks/${ep.id}/test`).set(o).expect(404);
    await t.http.delete(`/api/api-keys/${key.id}`).set(o).expect(404);
    await t.http.patch(`/api/members/${demoMember}/role`).set(o).send({ roleId: await roleId('STAFF') }).expect(404);
    await t.http.post(`/api/members/${demoMember}/suspend`).set(o).expect(404);
    await t.http.delete(`/api/members/${demoMember}`).set(o).expect(404);
    const custom = (await t.http.post('/api/roles').set(owner.auth).send({ name: `Iso ${RUN}`, permissions: ['contact:read'] }).expect(201)).body;
    await t.http.get(`/api/roles/${custom.id}`).set(o).expect(404);
    await t.http.patch(`/api/roles/${custom.id}`).set(o).send({ name: 'pwned' }).expect(404);
    await t.http.delete(`/api/roles/${custom.id}`).set(o).expect(404);
    // the key still works for its own tenant only
    const asKey = await t.http.get('/api/crm/contacts?q=Demo%20Private').set('x-api-key', key.key).expect(200);
    assert.ok(asKey.body.items.some((c: { id: string }) => c.id === demoContact));

    await t.http.delete(`/api/webhooks/${ep.id}`).set(owner.auth).expect(204);
    await t.http.delete(`/api/api-keys/${key.id}`).set(owner.auth).expect(204);
    await t.http.delete(`/api/roles/${custom.id}`).set(owner.auth).expect(204);
  });
});

// =============================================================================================================
describe('organization profile & branding', () => {
  let org: TestOrg;
  const patch = (body: object) => t.http.patch('/api/organization').set(org.session.auth).send(body);

  before(async () => {
    org = await createOrg('brand');
  });

  it('WCAG contrast helper matches the reference ratios', () => {
    assert.ok(Math.abs(contrastWithWhite('#000000') - 21) < 0.001);
    assert.ok(Math.abs(contrastWithWhite('#FFFFFF') - 1) < 0.001);
    assert.ok(Math.abs(contrastWithWhite('#767676') - 4.54) < 0.01);
    assert.ok(Math.abs(contrastWithWhite('#777777') - 4.48) < 0.01);
  });

  it('rejects a primary colour with < 4.5:1 contrast against white text (boundary: #767676 ok, #777777 not)', async () => {
    for (const bad of ['#FFFF00', '#F59E0B', '#777777', '#ffffff']) {
      const res = await patch({ brandPrimaryHex: bad }).expect(422);
      assert.equal(res.body.code, 'BRAND_CONTRAST_TOO_LOW');
      assert.ok(res.body.details.ratio < 4.5);
    }
    assert.equal((await t.http.get('/api/organization').set(org.session.auth).expect(200)).body.brandPrimaryHex, null, 'a rejected request changes nothing');
    const ok = await patch({ brandPrimaryHex: '#767676' }).expect(200);
    assert.equal(ok.body.brandPrimaryHex, '#767676');
    assert.equal((await patch({ brandPrimaryHex: '#1d4ed8' }).expect(200)).body.brandPrimaryHex, '#1D4ED8', 'stored upper-case');
    // the accent colour is format-checked only
    assert.equal((await patch({ brandAccentHex: '#FFFF00' }).expect(200)).body.brandAccentHex, '#FFFF00');
    for (const malformed of ['#12', '1D4ED8', '#GGGGGG', 'red', '#1D4ED8FF']) {
      const res = await patch({ brandPrimaryHex: malformed }).expect(400);
      assert.equal(res.body.code, 'VALIDATION_ERROR');
    }
    assert.equal((await patch({ brandPrimaryHex: null, brandAccentHex: null }).expect(200)).body.brandPrimaryHex, null);
  });

  it('validates timezone (IANA), base currency, locale, logo URL and payment terms', async () => {
    assert.equal((await patch({ timezone: 'Mars/Phobos' }).expect(400)).body.code, 'INVALID_TIMEZONE');
    assert.equal((await patch({ timezone: 'asia/tokyo' }).expect(200)).body.timezone, 'Asia/Tokyo');
    assert.equal((await patch({ baseCurrencyCode: 'XXX' }).expect(400)).body.code, 'INVALID_CURRENCY');
    assert.equal((await patch({ baseCurrencyCode: 'eur' }).expect(200)).body.baseCurrencyCode, 'EUR');
    await patch({ defaultLocale: 'de' }).expect(400);
    assert.equal((await patch({ defaultLocale: 'tet' }).expect(200)).body.defaultLocale, 'tet');
    await patch({ logoUrl: 'javascript:alert(1)' }).expect(400);
    assert.equal((await patch({ logoUrl: 'https://cdn.example.test/logo.png' }).expect(200)).body.logoUrl, 'https://cdn.example.test/logo.png');
    await patch({ defaultPaymentTermsDays: 400 }).expect(400);
    const full = await patch({ name: `Renamed ${RUN}`, legalName: 'Renamed Lda', taxId: 'TL-123', country: 'tl', addressLine1: '1 Rua', city: 'Dili', invoiceFooter: 'Thanks!', invoiceTerms: 'Net 30', defaultPaymentTermsDays: 30 }).expect(200);
    assert.equal(full.body.country, 'TL');
    assert.equal(full.body.defaultPaymentTermsDays, 30);
    assert.equal(full.body.name, `Renamed ${RUN}`);
    assert.equal(full.body.slug, org.slug, 'slug is not editable');
    assert.equal(full.body.settings, undefined, 'internal columns are not exposed');
  });

  it('RBAC on the profile: STAFF cannot read it, SALES_CRM can read but not update; the base currency is locked once the ledger has entries', async () => {
    await t.http.get('/api/organization').set(staff.auth).expect(403);
    await t.http.get('/api/organization').set(sales.auth).expect(200);
    await t.http.patch('/api/organization').set(sales.auth).send({ name: 'x' }).expect(403);
    const demo = (await t.http.get('/api/organization').set(admin.auth).expect(200)).body;
    const locked = await t.http.patch('/api/organization').set(owner.auth).send({ baseCurrencyCode: demo.baseCurrencyCode === 'EUR' ? 'USD' : 'EUR' }).expect(409);
    assert.equal(locked.body.code, 'BASE_CURRENCY_LOCKED');
    assert.equal((await t.http.get('/api/organization').set(admin.auth).expect(200)).body.baseCurrencyCode, demo.baseCurrencyCode);
  });
});

// =============================================================================================================
describe('modules', () => {
  let org: TestOrg;

  before(async () => {
    org = await createOrg('mods');
  });

  it('lists every toggleable module with its flag; CORE is not toggleable; needs organization:manage_modules', async () => {
    const list = (await t.http.get('/api/organization/modules').set(org.session.auth).expect(200)).body as { module: string; enabled: boolean }[];
    assert.equal(list.length, 14);
    assert.ok(!list.some((m) => m.module === 'CORE'));
    assert.equal(list.find((m) => m.module === 'CRM')!.enabled, true);
    assert.equal(list.find((m) => m.module === 'LICENSING')!.enabled, false);
    const core = await t.http.patch('/api/organization/modules/CORE').set(org.session.auth).send({ enabled: false }).expect(400);
    assert.equal(core.body.code, 'MODULE_NOT_TOGGLEABLE');
    await t.http.patch('/api/organization/modules/BOGUS').set(org.session.auth).send({ enabled: false }).expect(400);
    await t.http.patch('/api/organization/modules/CRM').set(org.session.auth).send({}).expect(400);
    // ADMIN may read but not toggle
    const denied = await t.http.patch('/api/organization/modules/CRM').set(admin.auth).send({ enabled: false }).expect(403);
    assert.equal(denied.body.code, 'MISSING_PERMISSION');
    await t.http.get('/api/organization/modules').set(admin.auth).expect(200);
    await t.http.get('/api/organization/modules').set(staff.auth).expect(403);
  });

  it('disabling a module blocks its endpoints immediately; re-enabling restores them', async () => {
    const hit = () => t.http.get('/api/crm/contacts').set(org.session.auth);
    await hit().expect(200);
    const off = await t.http.patch('/api/organization/modules/CRM').set(org.session.auth).send({ enabled: false }).expect(200);
    assert.equal(off.body.enabled, false);
    const blocked = await hit().expect(403);
    assert.equal(blocked.body.code, 'MODULE_DISABLED');
    await t.http.get('/api/crm/leads').set(org.session.auth).expect(403);
    await t.http.get('/api/organization').set(org.session.auth).expect(200); // CORE stays available
    const listed = (await t.http.get('/api/organization/modules').set(org.session.auth).expect(200)).body;
    assert.equal(listed.find((m: { module: string }) => m.module === 'CRM').enabled, false);
    await t.http.patch('/api/organization/modules/CRM').set(org.session.auth).send({ enabled: true }).expect(200);
    await hit().expect(200);
    // a module that has no row yet can be switched on
    await t.http.patch('/api/organization/modules/MARKETING').set(org.session.auth).send({ enabled: true }).expect(200);
    assert.equal((await t.http.get('/api/organization/modules').set(org.session.auth).expect(200)).body.find((m: { module: string }) => m.module === 'MARKETING').enabled, true);
  });
});

// =============================================================================================================
describe('members: invitations', () => {
  let org: TestOrg;
  const email = `invitee-${uid()}@example.test`;
  const invite = (body: object, s: Session = org.session) => t.http.post('/api/members/invite').set(s.auth).send(body);

  before(async () => {
    org = await createOrg('inv');
  });

  it('invite -> e-mail with a hashed 7-day token -> accept-invite -> login works', async () => {
    const staffRole = await roleId('STAFF');
    const res = await invite({ email: email.toUpperCase(), roleId: staffRole, name: 'New Person' }).expect(201);
    assert.equal(res.body.status, 'INVITED');
    assert.equal(res.body.user.email, email);
    assert.equal(res.body.role.key, 'STAFF');
    assert.ok(!JSON.stringify(res.body).toLowerCase().includes('token'), 'the API never returns the token');

    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.status, 'INVITED');
    assert.equal(user.passwordHash, null, 'no password until the invitation is accepted');
    const row = await t.prisma.authToken.findFirstOrThrow({ where: { userId: user.id, purpose: 'INVITE' } });
    assert.equal(row.organizationId, org.orgId);
    assert.equal(row.roleId, staffRole);
    const days = (row.expiresAt.getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 6.99 && days <= 7.001, `expires in 7 days (got ${days})`);

    const raw = await inviteToken(email);
    assert.equal(row.tokenHash, sha256(raw), 'only the sha256 of the emailed token is stored');
    assert.notEqual(row.tokenHash, raw);
    const log = await t.prisma.emailLog.findFirstOrThrow({ where: { organizationId: org.orgId, toEmail: email } });
    assert.match(log.subject, /invited/i, 'an EmailLog row was written');

    await t.http.post('/api/auth/login').send({ email, password: 'Welcome!Invite1' }).expect(401);
    const dup = await invite({ email, roleId: staffRole }).expect(409);
    assert.equal(dup.body.code, 'ALREADY_INVITED');

    // resend invalidates the earlier link
    await t.http.post(`/api/members/${res.body.id}/resend-invite`).set(org.session.auth).expect(200);
    const fresh = await waitFor(async () => (await inviteTokens(email)).find((x) => x !== raw));
    const stale = await t.http.post('/api/auth/accept-invite').send({ token: raw, name: 'New Person', password: 'Welcome!Invite1' }).expect(400);
    assert.equal(stale.body.code, 'INVALID_TOKEN');

    const accepted = await t.http.post('/api/auth/accept-invite').send({ token: fresh, name: 'New Person', password: 'Welcome!Invite1' }).expect(201);
    assert.ok(accepted.body.accessToken);
    assert.equal(accepted.body.organizationId, org.orgId);
    await t.http.post('/api/auth/accept-invite').send({ token: fresh, name: 'New Person', password: 'Welcome!Invite1' }).expect(400); // single use

    const loggedIn = await login(t, email, 'Welcome!Invite1');
    assert.equal(loggedIn.orgId, org.orgId);
    const me = await t.http.get('/api/auth/me').set(loggedIn.auth).expect(200);
    assert.equal(me.body.role, 'STAFF');
    const list = (await t.http.get('/api/members?status=ACTIVE').set(org.session.auth).expect(200)).body;
    assert.ok(list.items.some((m: { user: { email: string }; status: string }) => m.user.email === email && m.status === 'ACTIVE'));
    assert.equal((await invite({ email, roleId: staffRole }).expect(409)).body.code, 'ALREADY_MEMBER');
  });

  it('needs user:invite; roles from other organizations / unknown roles are rejected', async () => {
    const other = await createOrg('inv2');
    const custom = (await t.http.post('/api/roles').set(other.session.auth).send({ name: `Mine ${RUN}`, permissions: ['contact:read'] }).expect(201)).body;
    const e = `x-${uid()}@example.test`;
    assert.equal((await invite({ email: e, roleId: custom.id }).expect(400)).body.code, 'INVALID_ROLE');
    assert.equal((await invite({ email: e, roleId: 'nope' }).expect(400)).body.code, 'INVALID_ROLE');
    await invite({ email: 'not-an-email', roleId: await roleId('STAFF') }).expect(400);
    await t.http.post('/api/members/invite').set(staff.auth).send({ email: e, roleId: await roleId('STAFF') }).expect(403);
    assert.equal(await t.prisma.user.count({ where: { email: e } }), 0, 'nothing was created by a rejected invite');
  });
});

// =============================================================================================================
describe('SECURITY: privilege escalation, SUPER_ADMIN, last owner, own role', () => {
  let org: TestOrg;
  let adminU: TestUser;
  let hrU: TestUser;
  let staffU: TestUser;
  let ownerRoleId: string;
  const by = (s: Session) => ({
    invite: (body: object) => t.http.post('/api/members/invite').set(s.auth).send(body),
    role: (membershipId: string, rid: string) => t.http.patch(`/api/members/${membershipId}/role`).set(s.auth).send({ roleId: rid }),
    suspend: (membershipId: string) => t.http.post(`/api/members/${membershipId}/suspend`).set(s.auth),
    remove: (membershipId: string) => t.http.delete(`/api/members/${membershipId}`).set(s.auth),
  });
  const mail = (l: string) => `${l}-${uid()}@example.test`;

  before(async () => {
    org = await createOrg('sec');
    adminU = await addUser(org.orgId, org.slug, 'ADMIN', 'secadmin');
    hrU = await addUser(org.orgId, org.slug, 'HR_MANAGER', 'sechr');
    staffU = await addUser(org.orgId, org.slug, 'STAFF', 'secstaff');
    ownerRoleId = await roleId('OWNER');
  });

  it('(1) roles can only be assigned if their permissions are a subset of the caller\'s', async () => {
    const adm = by(adminU.session);
    const esc = await adm.invite({ email: mail('o'), roleId: ownerRoleId }).expect(403);
    assert.equal(esc.body.code, 'PRIVILEGE_ESCALATION');
    assert.ok(esc.body.details.missing.includes('organization:manage_modules'));
    await adm.invite({ email: mail('acc'), roleId: await roleId('ACCOUNTANT') }).expect(201); // a subset is fine
    await adm.invite({ email: mail('adm'), roleId: await roleId('ADMIN') }).expect(201); // ...and so is an equal set

    // HR_MANAGER has user:invite but a narrower permission set than STAFF (no task:delete...): cannot invite STAFF, can invite HR_MANAGER
    const hr = by(hrU.session);
    assert.equal((await hr.invite({ email: mail('s'), roleId: await roleId('STAFF') }).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    await hr.invite({ email: mail('h'), roleId: await roleId('HR_MANAGER') }).expect(201); // equal set is allowed

    // changing a role is the same check, plus you cannot manage someone who outranks you
    assert.equal((await adm.role(staffU.membershipId, ownerRoleId).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    assert.equal((await adm.role(org.membershipId, await roleId('STAFF')).expect(403)).body.code, 'TARGET_OUTRANKS_CALLER');
    assert.equal((await adm.suspend(org.membershipId).expect(403)).body.code, 'TARGET_OUTRANKS_CALLER');
    assert.equal((await adm.remove(org.membershipId).expect(403)).body.code, 'TARGET_OUTRANKS_CALLER');
    const m = await t.prisma.membership.findUniqueOrThrow({ where: { id: org.membershipId }, include: { role: true } });
    assert.equal(m.role.key, 'OWNER');
    assert.equal(m.status, 'ACTIVE');

    // custom roles: permissions must be known and a subset of the creator's
    const limited = (await t.http.post('/api/roles').set(org.session.auth).send({ name: `Limited ${RUN}`, permissions: ['role:read', 'role:manage', 'user:read', 'user:invite', 'contact:read'] }).expect(201)).body;
    const mgr = await addUser(org.orgId, org.slug, { roleId: limited.id }, 'secmgr');
    const mgrRoles = (body: object) => t.http.post('/api/roles').set(mgr.session.auth).send(body);
    assert.equal((await mgrRoles({ name: `Wants invoices ${RUN}`, permissions: ['invoice:read'] }).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    assert.equal((await mgrRoles({ name: `Wants all ${RUN}`, permissions: ['contact:read', 'role:manage', 'api_key:manage'] }).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    assert.equal(await t.prisma.role.count({ where: { organizationId: org.orgId, name: { in: [`Wants invoices ${RUN}`, `Wants all ${RUN}`] } } }), 0);
    const okRole = await mgrRoles({ name: `Readers ${RUN}`, permissions: ['contact:read', 'user:read'] }).expect(201);
    assert.deepEqual(okRole.body.permissions, ['contact:read', 'user:read']);
    assert.equal((await by(mgr.session).invite({ email: mail('m'), roleId: await roleId('ADMIN') }).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    await by(mgr.session).invite({ email: mail('m2'), roleId: okRole.body.id }).expect(201);
    // the manager cannot edit a role that is more powerful than they are
    assert.equal((await t.http.patch(`/api/roles/${limited.id}`).set(mgr.session.auth).send({ permissions: ['role:read', 'role:manage', 'user:read', 'user:invite'] }).expect(200)).status, 200); // a role at the caller's own level may be edited
    const strong = (await t.http.post('/api/roles').set(org.session.auth).send({ name: `Strong ${RUN}`, permissions: ['invoice:read', 'contact:read'] }).expect(201)).body;
    assert.equal((await t.http.patch(`/api/roles/${strong.id}`).set(mgr.session.auth).send({ permissions: ['contact:read'] }).expect(403)).body.code, 'PRIVILEGE_ESCALATION');
    assert.equal((await t.http.delete(`/api/roles/${strong.id}`).set(admin.auth).expect(403)).body.code, 'MISSING_PERMISSION');
  });

  it('(1b) API-key scopes must be a subset of the creator\'s permissions', async () => {
    const adm = (body: object) => t.http.post('/api/api-keys').set(adminU.session.auth).send(body);
    const esc = await adm({ name: `${RUN} esc`, scopes: ['contact:read', 'organization:manage_modules'] }).expect(403);
    assert.equal(esc.body.code, 'PRIVILEGE_ESCALATION');
    assert.equal((await adm({ name: `${RUN} plat`, scopes: ['platform:impersonate'] }).expect(403)).body.code, 'ROLE_NOT_ASSIGNABLE');
    assert.equal((await adm({ name: `${RUN} bogus`, scopes: ['foo:bar'] }).expect(400)).body.code, 'INVALID_SCOPE');
    await adm({ name: `${RUN} empty`, scopes: [] }).expect(400);
    await adm({ name: `${RUN} fine`, scopes: ['contact:read'] }).expect(201);
    await t.http.post('/api/api-keys').set(hrU.session.auth).send({ name: 'x', scopes: ['contact:read'] }).expect(403); // HR has no api_key:manage
    assert.equal(await t.prisma.apiKey.count({ where: { organizationId: org.orgId, name: { in: [`${RUN} esc`, `${RUN} plat`, `${RUN} bogus`] } } }), 0);
  });

  it('(2) the SUPER_ADMIN role can never be assigned through the API (not even by a super admin)', async () => {
    const sa = await roleId('SUPER_ADMIN');
    assert.equal((await by(org.session).invite({ email: mail('sa'), roleId: sa }).expect(403)).body.code, 'ROLE_NOT_ASSIGNABLE');
    assert.equal((await by(org.session).role(staffU.membershipId, sa).expect(403)).body.code, 'ROLE_NOT_ASSIGNABLE');
    assert.equal((await by(superAdmin).invite({ email: mail('sa2'), roleId: sa }).expect(403)).body.code, 'ROLE_NOT_ASSIGNABLE');
    // nor can a custom role carry platform permissions
    for (const s of [org.session, superAdmin]) {
      const res = await t.http.post('/api/roles').set(s.auth).send({ name: `Plat ${RUN}`, permissions: ['platform:manage_tenants'] }).expect(403);
      assert.equal(res.body.code, 'ROLE_NOT_ASSIGNABLE');
    }
    assert.equal(await t.prisma.role.count({ where: { name: `Plat ${RUN}` } }), 0);
    // the role is invisible to ordinary tenants
    const roles = (await t.http.get('/api/roles').set(org.session.auth).expect(200)).body;
    assert.ok(!roles.some((r: { key: string }) => r.key === 'SUPER_ADMIN'));
    const saRoles = (await t.http.get('/api/roles').set(superAdmin.auth).expect(200)).body;
    assert.equal(saRoles.find((r: { key: string }) => r.key === 'SUPER_ADMIN').assignable, false);
    assert.equal(await t.prisma.membership.count({ where: { organizationId: org.orgId, role: { key: 'SUPER_ADMIN' } } }), 0, 'no super-admin membership appeared in the tenant');
  });

  it('(4) users cannot change their own role', async () => {
    const own = await by(org.session).role(org.membershipId, await roleId('ADMIN')).expect(403);
    assert.equal(own.body.code, 'CANNOT_CHANGE_OWN_ROLE');
    assert.equal((await by(adminU.session).role(adminU.membershipId, await roleId('STAFF')).expect(403)).body.code, 'CANNOT_CHANGE_OWN_ROLE');
    assert.equal((await by(staffU.session).role(staffU.membershipId, ownerRoleId).expect(403)).body.code, 'MISSING_PERMISSION'); // STAFF cannot even call the route
    assert.equal((await t.prisma.membership.findUniqueOrThrow({ where: { id: adminU.membershipId }, include: { role: true } })).role.key, 'ADMIN');
  });

  it('(3) the last active OWNER can not be demoted, suspended or removed', async () => {
    // a custom role holding every OWNER permission lets someone other than the owner attempt it
    const ownerPerms = ((await t.http.get('/api/roles').set(org.session.auth).expect(200)).body as { key: string; permissions: string[] }[]).find((r) => r.key === 'OWNER')!.permissions;
    const clone = (await t.http.post('/api/roles').set(org.session.auth).send({ name: `OwnerLike ${RUN}`, permissions: ownerPerms }).expect(201)).body;
    const c = await addUser(org.orgId, org.slug, { roleId: clone.id }, 'seccustom');
    const byC = by(c.session);
    assert.equal((await byC.role(org.membershipId, await roleId('ADMIN')).expect(409)).body.code, 'LAST_OWNER');
    assert.equal((await byC.suspend(org.membershipId).expect(409)).body.code, 'LAST_OWNER');
    assert.equal((await byC.remove(org.membershipId).expect(409)).body.code, 'LAST_OWNER');
    // ...and the owner themself cannot leave or suspend themself either
    assert.equal((await by(org.session).remove(org.membershipId).expect(409)).body.code, 'LAST_OWNER');
    assert.equal((await by(org.session).suspend(org.membershipId).expect(409)).body.code, 'LAST_OWNER');
    let m = await t.prisma.membership.findUniqueOrThrow({ where: { id: org.membershipId }, include: { role: true } });
    assert.equal(m.role.key, 'OWNER');
    assert.equal(m.status, 'ACTIVE');

    // with a second active owner the first one can be demoted...
    const o2 = await addUser(org.orgId, org.slug, 'OWNER', 'secowner2');
    const demoted = await byC.role(org.membershipId, await roleId('ADMIN')).expect(200);
    assert.equal(demoted.body.role.key, 'ADMIN');
    // ...but then the second one is the last
    assert.equal((await byC.role(o2.membershipId, await roleId('ADMIN')).expect(409)).body.code, 'LAST_OWNER');
    assert.equal((await byC.suspend(o2.membershipId).expect(409)).body.code, 'LAST_OWNER');
    assert.equal((await byC.remove(o2.membershipId).expect(409)).body.code, 'LAST_OWNER');
    m = await t.prisma.membership.findUniqueOrThrow({ where: { id: o2.membershipId }, include: { role: true } });
    assert.equal(m.role.key, 'OWNER');
    // a suspended owner does not count as an active owner: re-promote the first one, suspend the second, then the first is protected again
    await byC.role(org.membershipId, ownerRoleId).expect(200);
    await byC.suspend(o2.membershipId).expect(200);
    assert.equal((await byC.suspend(org.membershipId).expect(409)).body.code, 'LAST_OWNER');
    await byC.remove(o2.membershipId).expect(204);
  });

  it('suspend / reactivate / remove take effect immediately; self-suspend is refused', async () => {
    const adm = by(adminU.session);
    await t.http.get('/api/crm/contacts').set(staffU.session.auth).expect(200);
    const s = await adm.suspend(staffU.membershipId).expect(200);
    assert.equal(s.body.status, 'SUSPENDED');
    assert.equal((await t.http.get('/api/crm/contacts').set(staffU.session.auth).expect(403)).body.code, 'NOT_A_MEMBER');
    assert.equal((await adm.suspend(staffU.membershipId).expect(409)).body.code, 'NOT_ACTIVE');
    assert.equal((await t.http.post(`/api/members/${staffU.membershipId}/reactivate`).set(adminU.session.auth).expect(200)).body.status, 'ACTIVE');
    await t.http.get('/api/crm/contacts').set(staffU.session.auth).expect(200);
    assert.equal((await adm.suspend(adminU.membershipId).expect(400)).body.code, 'CANNOT_SUSPEND_SELF');
    await adm.remove(staffU.membershipId).expect(204);
    assert.equal((await t.http.get('/api/crm/contacts').set(staffU.session.auth).expect(403)).body.code, 'NOT_A_MEMBER');
    assert.equal(await t.prisma.membership.count({ where: { id: staffU.membershipId } }), 0);
    await adm.remove(staffU.membershipId).expect(404);
  });
});

// =============================================================================================================
describe('roles', () => {
  let org: TestOrg;
  let custom: { id: string };

  before(async () => {
    org = await createOrg('roles');
  });

  it('lists system roles + own custom roles with permission keys; system roles are immutable', async () => {
    const roles = (await t.http.get('/api/roles').set(org.session.auth).expect(200)).body as { id: string; key: string; isSystem: boolean; permissions: string[]; assignable: boolean }[];
    for (const k of ['OWNER', 'ADMIN', 'ACCOUNTANT', 'SALES_CRM', 'HR_MANAGER', 'SUPPORT_AGENT', 'STAFF', 'CLIENT']) assert.ok(roles.some((r) => r.key === k), `${k} listed`);
    const ownerRole = roles.find((r) => r.key === 'OWNER')!;
    assert.ok(ownerRole.isSystem && ownerRole.permissions.includes('invoice:send') && !ownerRole.permissions.some((p) => p.startsWith('platform:')));
    assert.ok(roles.filter((r) => r.key !== 'CLIENT').every((r) => r.assignable !== undefined));
    const patch = await t.http.patch(`/api/roles/${ownerRole.id}`).set(org.session.auth).send({ name: 'Boss', permissions: ['contact:read'] }).expect(409);
    assert.equal(patch.body.code, 'SYSTEM_ROLE_IMMUTABLE');
    assert.equal((await t.http.delete(`/api/roles/${ownerRole.id}`).set(org.session.auth).expect(409)).body.code, 'SYSTEM_ROLE_IMMUTABLE');
    assert.equal((await t.http.get(`/api/roles/${ownerRole.id}`).set(org.session.auth).expect(200)).body.key, 'OWNER');
    await t.http.get('/api/roles').set(sales.auth).expect(403); // SALES_CRM has no role:read
    assert.equal((await t.http.get('/api/roles').set(admin.auth).expect(200)).status, 200); // ADMIN reads...
    await t.http.post('/api/roles').set(admin.auth).send({ name: 'x', permissions: ['contact:read'] }).expect(403); // ...but cannot manage
  });

  it('custom role CRUD; a role with members cannot be deleted; permission changes apply immediately', async () => {
    const bad = await t.http.post('/api/roles').set(org.session.auth).send({ name: `Crm ${RUN}`, permissions: ['contact:read', 'nope:nope'] }).expect(400);
    assert.equal(bad.body.code, 'UNKNOWN_PERMISSION');
    const created = await t.http.post('/api/roles').set(org.session.auth).send({ name: `Crm ${RUN}`, description: 'Read contacts', permissions: ['contact:read', 'contact:read', 'lead:read'] }).expect(201);
    custom = created.body;
    assert.deepEqual(created.body.permissions, ['contact:read', 'lead:read'], 'de-duplicated and sorted');
    assert.equal(created.body.key, 'CUSTOM');
    assert.equal(created.body.isSystem, false);
    assert.equal(created.body.organizationId, org.orgId);
    assert.equal((await t.http.post('/api/roles').set(org.session.auth).send({ name: `Crm ${RUN}`, permissions: ['contact:read'] }).expect(409)).body.code, 'ROLE_EXISTS');
    assert.equal((await t.http.post('/api/roles').set(org.session.auth).send({ name: 'Owner', permissions: ['contact:read'] }).expect(409)).body.code, 'ROLE_EXISTS', 'cannot shadow a system role name');

    const member = await addUser(org.orgId, org.slug, { roleId: custom.id }, 'rolemember');
    await t.http.get('/api/crm/contacts').set(member.session.auth).expect(200);
    await t.http.get('/api/crm/lead-stages').set(member.session.auth).expect(200);
    await t.http.post('/api/crm/contacts').set(member.session.auth).send({ name: 'x' }).expect(403);

    const upd = await t.http.patch(`/api/roles/${custom.id}`).set(org.session.auth).send({ name: `Crm2 ${RUN}`, permissions: ['contact:read', 'contact:create'] }).expect(200);
    assert.deepEqual(upd.body.permissions, ['contact:create', 'contact:read']);
    assert.equal(upd.body.memberCount, 1);
    await t.http.post('/api/crm/contacts').set(member.session.auth).send({ name: `${RUN} by custom role` }).expect(201); // no 30s cache lag
    await t.http.get('/api/crm/lead-stages').set(member.session.auth).expect(403);

    assert.equal((await t.http.delete(`/api/roles/${custom.id}`).set(org.session.auth).expect(409)).body.code, 'ROLE_IN_USE');
    await t.http.delete(`/api/members/${member.membershipId}`).set(org.session.auth).expect(204);
    await t.http.delete(`/api/roles/${custom.id}`).set(org.session.auth).expect(204);
    await t.http.get(`/api/roles/${custom.id}`).set(org.session.auth).expect(404);
  });
});

// =============================================================================================================
describe('API keys', () => {
  let org: TestOrg;
  let key: { id: string; key: string; prefix: string };

  before(async () => {
    org = await createOrg('keys');
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} keyed` }).expect(201);
  });

  it('creates a key in the documented format and shows the secret exactly once', async () => {
    const res = await t.http.post('/api/api-keys').set(org.session.auth).send({ name: `${RUN} reader`, scopes: ['contact:read'], rateLimitPerMin: 60 }).expect(201);
    key = res.body;
    assert.match(key.key, /^670b_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    assert.equal(key.prefix, key.key.slice(0, 13), 'prefix = 670b_ + 8 hex');
    const row = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    assert.equal(row.keyHash, sha256(key.key), 'sha256 of the WHOLE key');
    assert.ok(!JSON.stringify(row).includes(key.key.slice(14)), 'the secret part is not stored anywhere');
    assert.deepEqual(row.scopes, ['contact:read']);

    const list = await t.http.get('/api/api-keys').set(org.session.auth).expect(200);
    const listed = list.body.find((k: { id: string }) => k.id === key.id);
    assert.equal(listed.prefix, key.prefix);
    assert.deepEqual(listed.scopes, ['contact:read']);
    assert.equal(listed.lastUsedAt, null);
    assert.equal(listed.key, undefined);
    assert.equal(listed.keyHash, undefined);
    assert.ok(!JSON.stringify(list.body).includes(key.key.slice(14)));
    // two keys never collide
    const second = (await t.http.post('/api/api-keys').set(org.session.auth).send({ name: `${RUN} second`, scopes: ['contact:read'] }).expect(201)).body;
    assert.notEqual(second.key, key.key);
    await t.http.delete(`/api/api-keys/${second.id}`).set(org.session.auth).expect(204);
    await t.http.get('/api/api-keys').set(staff.auth).expect(403);
    await t.http.post('/api/api-keys').set(sales.auth).send({ name: 'x', scopes: ['contact:read'] }).expect(403);
    await t.http.post('/api/api-keys').set(org.session.auth).send({ name: 'x', scopes: ['contact:read'], expiresAt: '2001-01-01' }).expect(400);
  });

  it('x-api-key authenticates with the key\'s scopes: allowed route works, anything else is denied', async () => {
    const hit = (method: 'get' | 'post', path: string, body?: object) => t.http[method](path).set('x-api-key', key.key).send(body);
    const ok = await hit('get', '/api/crm/contacts').expect(200);
    assert.ok(ok.body.items.some((c: { name: string }) => c.name === `${RUN} keyed`));
    const noScope = await hit('get', '/api/crm/lead-stages').expect(403);
    assert.equal(noScope.body.code, 'MISSING_PERMISSION');
    await hit('post', '/api/crm/contacts', { name: 'nope' }).expect(403);
    await hit('get', '/api/organization/modules').expect(403);
    await hit('get', '/api/api-keys').expect(403);
    await hit('get', '/api/members').expect(403);
    await t.http.get('/api/crm/contacts').set('x-api-key', `${key.key}x`).expect(401);
    await t.http.get('/api/crm/contacts').set('x-api-key', '670b_00000000_nope').expect(401);
    const used = await waitFor(async () => (await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).lastUsedAt);
    assert.ok(used, 'lastUsedAt is stamped');
    const list = (await t.http.get('/api/api-keys').set(org.session.auth).expect(200)).body;
    assert.ok(list.find((k: { id: string }) => k.id === key.id).lastUsedAt);
  });

  it('a revoked key returns 401', async () => {
    await t.http.delete(`/api/api-keys/${key.id}`).set(org.session.auth).expect(204);
    const res = await t.http.get('/api/crm/contacts').set('x-api-key', key.key).expect(401);
    assert.equal(res.body.code, 'INVALID_API_KEY');
    await t.http.delete(`/api/api-keys/${key.id}`).set(org.session.auth).expect(204); // idempotent
    const list = (await t.http.get('/api/api-keys').set(org.session.auth).expect(200)).body;
    assert.ok(list.find((k: { id: string }) => k.id === key.id).revokedAt);
    await t.http.delete('/api/api-keys/does-not-exist').set(org.session.auth).expect(404);
  });
});

// =============================================================================================================
describe('webhooks', () => {
  let org: TestOrg;
  let ep: { id: string; secret: string; url: string };

  before(async () => {
    org = await createOrg('hooks');
  });

  it('URL guard rejects loopback, link-local/metadata, private ranges and non-http(s) schemes (allowPrivate=false)', async () => {
    const reject = async (url: string, code?: string) => {
      await assert.rejects(assertSafeWebhookUrl(url, false), (e: { code?: string }) => (code ? e.code === code : typeof e.code === 'string'), `${url} must be rejected`);
    };
    await reject('http://127.0.0.1/hook', 'WEBHOOK_URL_PRIVATE');
    await reject('http://127.0.0.1:8080/hook', 'WEBHOOK_URL_PRIVATE');
    await reject('http://169.254.169.254/latest/meta-data/', 'WEBHOOK_URL_PRIVATE');
    await reject('file:///etc/passwd', 'WEBHOOK_URL_SCHEME');
    await reject('ftp://example.test/x', 'WEBHOOK_URL_SCHEME');
    await reject('gopher://127.0.0.1/', 'WEBHOOK_URL_SCHEME');
    await reject('javascript:alert(1)', 'WEBHOOK_URL_SCHEME');
    await reject('http://localhost:3000/', 'WEBHOOK_URL_PRIVATE'); // resolved through DNS / hosts
    await reject('http://[::1]/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://[::ffff:127.0.0.1]/', 'WEBHOOK_URL_PRIVATE'); // IPv4-mapped IPv6
    await reject('http://[::ffff:a9fe:a9fe]/', 'WEBHOOK_URL_PRIVATE'); // ...in hex form (169.254.169.254)
    await reject('http://[fd00::1]/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://[fe80::1]/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://2130706433/', 'WEBHOOK_URL_PRIVATE'); // decimal 127.0.0.1
    await reject('http://0x7f.1/', 'WEBHOOK_URL_PRIVATE'); // hex / short-form 127.0.0.1
    await reject('http://0.0.0.0/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://10.0.0.5/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://172.16.4.4/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://192.168.1.1/', 'WEBHOOK_URL_PRIVATE');
    await reject('http://100.64.0.1/', 'WEBHOOK_URL_PRIVATE'); // CGNAT
    await reject('https://user:pw@93.184.216.34/', 'WEBHOOK_URL_CREDENTIALS');
    await reject('not a url', 'WEBHOOK_URL_INVALID');
    await reject('', 'WEBHOOK_URL_INVALID');
    await assert.rejects(assertSafeWebhookUrl('http://93.184.216.34/hook', false, { requireHttps: true }), (e: { code?: string }) => e.code === 'WEBHOOK_URL_HTTPS_REQUIRED');

    // public addresses pass and are returned for pinning
    const ok = await assertSafeWebhookUrl('https://93.184.216.34/hook', false);
    assert.deepEqual(ok.addresses, ['93.184.216.34']);
    assert.equal(ok.url.protocol, 'https:');
    await assertSafeWebhookUrl('http://93.184.216.34/hook', false);
    // allowPrivate only relaxes the address check, never the scheme
    await assertSafeWebhookUrl('http://127.0.0.1:9/hook', true);
    await assert.rejects(assertSafeWebhookUrl('file:///etc/passwd', true), (e: { code?: string }) => e.code === 'WEBHOOK_URL_SCHEME');
  });

  it('CRUD: validates events and URL, generates a whsec_ secret shown once and stored encrypted', async () => {
    const post = (body: object) => t.http.post('/api/webhooks').set(org.session.auth).send(body);
    assert.equal((await post({ url: 'file:///etc/passwd', events: ['*'] }).expect(400)).body.code, 'WEBHOOK_URL_SCHEME');
    assert.equal((await post({ url: 'http://127.0.0.1:9/h', events: ['invoice.exploded'] }).expect(400)).body.code, 'VALIDATION_ERROR');
    await post({ url: 'http://127.0.0.1:9/h', events: [] }).expect(400);
    for (const e of WEBHOOK_EVENTS) assert.ok(typeof e === 'string');
    assert.ok(WEBHOOK_EVENTS.includes('hosting.status_changed') && WEBHOOK_EVENTS.includes('*'));

    const res = await post({ url: 'http://127.0.0.1:9/hook', description: 'Local receiver', events: ['invoice.paid', 'lead.converted', 'invoice.paid'] }).expect(201);
    ep = res.body;
    assert.match(ep.secret, /^whsec_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(res.body.events, ['invoice.paid', 'lead.converted']);
    assert.equal(res.body.secretCiphertext, undefined);

    const row = await t.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } });
    assert.ok(!row.secretCiphertext.includes(ep.secret), 'stored encrypted, not plain');
    assert.match(row.secretCiphertext, /^v\d+\./);
    const { CryptoService } = await import('../src/common/crypto.service.js');
    assert.equal(t.app.get(CryptoService).decrypt(row.secretCiphertext), ep.secret, 'AES-GCM ciphertext decrypts to the shown secret');

    // the secret is NEVER returned again, from any endpoint
    const everything = [
      (await t.http.get('/api/webhooks').set(org.session.auth).expect(200)).body,
      (await t.http.get(`/api/webhooks/${ep.id}`).set(org.session.auth).expect(200)).body,
      (await t.http.patch(`/api/webhooks/${ep.id}`).set(org.session.auth).send({ description: 'Renamed' }).expect(200)).body,
      (await t.http.get(`/api/webhooks/${ep.id}/deliveries`).set(org.session.auth).expect(200)).body,
    ];
    for (const body of everything) {
      const s = JSON.stringify(body);
      assert.ok(!s.includes(ep.secret) && !s.includes('secretCiphertext') && !s.includes('whsec_'), 'no secret material in responses');
    }
    // PATCH: URL is re-validated; '*' collapses the subscription; re-enable resets failure state
    assert.equal((await t.http.patch(`/api/webhooks/${ep.id}`).set(org.session.auth).send({ url: 'ftp://x.test/' }).expect(400)).body.code, 'WEBHOOK_URL_SCHEME');
    const star = await t.http.patch(`/api/webhooks/${ep.id}`).set(org.session.auth).send({ events: ['invoice.paid', '*'] }).expect(200);
    assert.deepEqual(star.body.events, ['*']);
    await t.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { failureCount: 9, disabledAt: new Date(), isActive: false } });
    const back = await t.http.patch(`/api/webhooks/${ep.id}`).set(org.session.auth).send({ isActive: true }).expect(200);
    assert.equal(back.body.failureCount, 0);
    assert.equal(back.body.disabledAt, null);

    // permissions: STAFF cannot read or manage, ADMIN can
    await t.http.get('/api/webhooks').set(staff.auth).expect(403);
    await t.http.post('/api/webhooks').set(staff.auth).send({ url: 'https://93.184.216.34/', events: ['*'] }).expect(403);
    await t.http.get('/api/webhooks').set(sales.auth).expect(403);
    await t.http.get('/api/webhooks').set(admin.auth).expect(200);
  });

  it('POST /webhooks/:id/test sends a unique `ping` through the dispatcher; deliveries are paginated and filterable by status', async () => {
    const first = await t.http.post(`/api/webhooks/${ep.id}/test`).set(org.session.auth).expect(200);
    const second = await t.http.post(`/api/webhooks/${ep.id}/test`).set(org.session.auth).expect(200);
    assert.notEqual(first.body.eventId, second.body.eventId, 'each test has a unique eventId');
    assert.ok(first.body.deliveries >= 1);

    const all = (await t.http.get(`/api/webhooks/${ep.id}/deliveries?pageSize=1`).set(org.session.auth).expect(200)).body;
    assert.equal(all.items.length, 1);
    assert.equal(all.meta.total, 2);
    assert.equal(all.items[0].event, 'ping');
    assert.equal(all.items[0].endpointId, ep.id);
    assert.equal(all.items[0].payload.type, 'ping');
    const status = all.items[0].status as string;
    const filtered = (await t.http.get(`/api/webhooks/deliveries?status=${status}&endpointId=${ep.id}`).set(org.session.auth).expect(200)).body;
    assert.equal(filtered.meta.total, 2);
    const other = ['PENDING', 'SUCCESS', 'FAILED', 'EXHAUSTED'].find((s) => s !== status)!;
    assert.equal((await t.http.get(`/api/webhooks/deliveries?status=${other}`).set(org.session.auth).expect(200)).body.meta.total, 0);
    await t.http.get('/api/webhooks/deliveries?status=BOGUS').set(org.session.auth).expect(400);

    await t.http.patch(`/api/webhooks/${ep.id}`).set(org.session.auth).send({ isActive: false }).expect(200);
    assert.equal((await t.http.post(`/api/webhooks/${ep.id}/test`).set(org.session.auth).expect(409)).body.code, 'ENDPOINT_INACTIVE');
    await t.http.post('/api/webhooks/missing/test').set(org.session.auth).expect(404);
    await t.http.delete(`/api/webhooks/${ep.id}`).set(org.session.auth).expect(204);
    await t.http.get(`/api/webhooks/${ep.id}`).set(org.session.auth).expect(404);
  });
});

// =============================================================================================================
describe('logs & system health', () => {
  let org: TestOrg;

  before(async () => {
    org = await createOrg('logs');
    const now = Date.now();
    await t.prisma.jobLog.createMany({
      data: [
        { organizationId: org.orgId, queue: 'mail', jobName: 'send', status: 'FAILED' as const, error: 'smtp down', createdAt: new Date(now - 300_000) },
        { organizationId: org.orgId, queue: 'webhooks', jobName: 'deliver', status: 'FAILED' as const, error: 'timeout', createdAt: new Date(now - 600_000) },
        { organizationId: org.orgId, queue: 'mail', jobName: 'send', status: 'COMPLETED' as const, createdAt: new Date(now - 60_000) },
        { organizationId: org.orgId, queue: 'billing', jobName: 'dunning', status: 'FAILED' as const, error: 'old failure', createdAt: new Date(now - 3 * 86_400_000) },
      ],
    });
    await t.prisma.jobLog.create({ data: { queue: 'pdf', jobName: 'platform-only', status: 'FAILED', error: 'global job without an organization' } });
    await t.prisma.emailLog.create({ data: { organizationId: org.orgId, toEmail: `log-${RUN}@example.test`, fromEmail: 'no-reply@670biz.example.com', subject: `Hello ${RUN}`, status: 'FAILED', queuedAt: new Date(Date.now() - 5 * 86_400_000) } });
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} logged` }).expect(201);
  });

  it('every log endpoint is permission-gated', async () => {
    for (const path of ['/api/logs/activity', '/api/logs/emails', '/api/logs/jobs', '/api/system/health']) {
      assert.equal((await t.http.get(path).set(staff.auth).expect(403)).body.code, 'MISSING_PERMISSION', `STAFF denied on ${path}`);
      await t.http.get(path).expect(401);
    }
    // ACCOUNTANT holds activity_log:read only
    await t.http.get('/api/logs/activity').set(accountant.auth).expect(200);
    await t.http.get('/api/logs/emails').set(accountant.auth).expect(403);
    await t.http.get('/api/logs/jobs').set(accountant.auth).expect(403);
    await t.http.get('/api/system/health').set(accountant.auth).expect(403);
    await t.http.get('/api/system/health').set(sales.auth).expect(403);
    // an API key only reaches what its scopes say
    const key = (await t.http.post('/api/api-keys').set(org.session.auth).send({ name: `${RUN} logs`, scopes: ['email_log:read'] }).expect(201)).body;
    await t.http.get('/api/logs/emails').set('x-api-key', key.key).expect(200);
    await t.http.get('/api/logs/activity').set('x-api-key', key.key).expect(403);
  });

  it('activity log: audited actions appear, filterable and paginated; read-only', async () => {
    const created = await waitFor(async () => {
      const r = (await t.http.get('/api/logs/activity?action=contact.create&entityType=Contact').set(org.session.auth).expect(200)).body;
      return r.items.length ? r : undefined;
    });
    const row = created.items[0];
    assert.equal(row.organizationId, org.orgId);
    assert.equal(row.userId, org.userId);
    assert.equal(row.user.email, org.email);
    assert.equal(row.action, 'contact.create');
    const byUser = (await t.http.get(`/api/logs/activity?userId=${org.userId}&pageSize=1`).set(org.session.auth).expect(200)).body;
    assert.equal(byUser.items.length, 1);
    assert.ok(byUser.meta.total >= 1);
    const byRange = (await t.http.get(`/api/logs/activity?from=${today()}&to=${today()}`).set(org.session.auth).expect(200)).body;
    assert.ok(byRange.meta.total >= 1, 'today is inside the range (inclusive of the whole day)');
    assert.equal((await t.http.get('/api/logs/activity?from=2999-01-01').set(org.session.auth).expect(200)).body.meta.total, 0);
    assert.equal((await t.http.get('/api/logs/activity?to=2000-01-01').set(org.session.auth).expect(200)).body.meta.total, 0);
    assert.equal((await t.http.get('/api/logs/activity?from=01-01-2026').set(org.session.auth).expect(400)).body.code, 'VALIDATION_ERROR');
    for (const method of ['post', 'patch', 'delete'] as const) await t.http[method]('/api/logs/activity').set(org.session.auth).send({}).expect(404);
  });

  it('e-mail and job logs: scoped to the organization, filterable by status / queue / date range', async () => {
    const mails = (await t.http.get('/api/logs/emails').set(org.session.auth).expect(200)).body;
    assert.ok(mails.items.every((m: { organizationId: string }) => m.organizationId === org.orgId));
    assert.equal((await t.http.get(`/api/logs/emails?q=${RUN}`).set(org.session.auth).expect(200)).body.meta.total, 1);
    assert.equal((await t.http.get('/api/logs/emails?status=SENT').set(org.session.auth).expect(200)).body.meta.total, 0);
    assert.equal((await t.http.get('/api/logs/emails?status=FAILED').set(org.session.auth).expect(200)).body.meta.total, 1);
    assert.equal((await t.http.get(`/api/logs/emails?q=${RUN}&from=${today()}`).set(org.session.auth).expect(200)).body.meta.total, 0, 'queued 5 days ago');

    const jobs = (await t.http.get('/api/logs/jobs?pageSize=100').set(org.session.auth).expect(200)).body;
    assert.equal(jobs.meta.total, 4, 'organization-less (platform) job logs are not shown to tenants');
    assert.ok(jobs.items.every((j: { payload?: unknown }) => j.payload === undefined));
    assert.equal((await t.http.get('/api/logs/jobs?status=FAILED').set(org.session.auth).expect(200)).body.meta.total, 3);
    assert.equal((await t.http.get('/api/logs/jobs?queue=mail').set(org.session.auth).expect(200)).body.meta.total, 2);
    assert.equal((await t.http.get('/api/logs/jobs?status=FAILED&queue=mail&jobName=send').set(org.session.auth).expect(200)).body.meta.total, 1);
    assert.equal((await t.http.get(`/api/logs/jobs?from=${today()}&to=${today()}`).set(org.session.auth).expect(200)).body.meta.total, 3, 'the 3-day-old row is outside the range');
    assert.equal((await t.http.get('/api/logs/jobs?q=timeout').set(org.session.auth).expect(200)).body.meta.total, 1);
    const page = (await t.http.get('/api/logs/jobs?pageSize=3&page=2').set(org.session.auth).expect(200)).body;
    assert.equal(page.items.length, 1);
    assert.equal(page.meta.totalPages, 2);
  });

  it('GET /system/health: database latency, redis ping, per-queue counts and failed jobs of the last 24h', async () => {
    const res = (await t.http.get('/api/system/health').set(org.session.auth).expect(200)).body;
    assert.equal(res.status, 'ok');
    assert.equal(res.checks.database.status, 'ok');
    assert.equal(typeof res.checks.database.latencyMs, 'number');
    assert.equal(res.checks.redis.status, 'ok');
    assert.equal(typeof res.checks.redis.latencyMs, 'number');
    // BullMQ queues are shared by every tenant, so ordinary organizations must NOT see their depth...
    assert.deepEqual(Object.keys(res.checks.queues ?? {}), [], 'queue depth is platform-level information');
    // ...while the platform organization (super admin) does.
    const platform = await login(t, DEMO.superAdmin);
    const pres = (await t.http.get('/api/system/health').set(platform.auth).expect(200)).body;
    for (const q of ['mail', 'pdf', 'billing', 'webhooks', 'provisioning']) {
      const c = pres.checks.queues[q];
      assert.ok(c, `queue ${q} reported to the platform org`);
      for (const k of ['waiting', 'active', 'failed', 'delayed']) assert.equal(typeof c[k], 'number', `${q}.${k}`);
    }
    assert.equal(res.checks.failedJobsLast24h, 2, 'only this organization\'s FAILED rows from the last 24h (the 3-day-old and the platform-level ones are excluded)');
    assert.ok(!Number.isNaN(Date.parse(res.checkedAt)));
    // the demo owner holds system_health:read too
    assert.equal((await t.http.get('/api/system/health').set(owner.auth).expect(200)).body.checks.database.status, 'ok');
  });
});
