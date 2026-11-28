import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { PublicPortalController } from '../src/portal/portal.controller.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let demoOwner: Session;
const RUN = `sp${uid()}`;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const createdOrgs: string[] = [];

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
const invalidate = async (orgId: string) => {
  const { AccessService } = await import('../src/common/access.service.js');
  t.app.get(AccessService).invalidate(orgId);
};

async function addUser(orgId: string, slug: string, role: string | { roleId: string }, label: string): Promise<TestUser> {
  const email = `${label}-${uid()}@example.test`.toLowerCase(); // the API stores and looks up e-mails in lower case
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: await passwordHash() } });
  const m = await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: typeof role === 'string' ? await roleId(role) : role.roleId, status: 'ACTIVE' } });
  return { email, userId: user.id, membershipId: m.id, session: await login(t, email, PASSWORD, slug) };
}

async function createOrg(label: string, modules = ['ACCOUNTING', 'SALES', 'CRM', 'SUPPORT', 'CLIENT_PORTAL'], portalEnabled = false): Promise<TestOrg> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug, portalEnabled, brandPrimaryHex: '#0B4F5C' } });
  createdOrgs.push(org.id);
  await t.prisma.organizationModule.createMany({ data: modules.map((module) => ({ organizationId: org.id, module: module as never })) });
  return { ...(await addUser(org.id, slug, 'OWNER', label)), orgId: org.id, slug };
}

before(async () => {
  t = await boot();
  demoOwner = await login(t, DEMO.owner);
});

after(async () => {
  // Fresh orgs created by this run are removed (cascades); the shared demo org is never touched.
  for (const id of createdOrgs) {
    try {
      const users = await t.prisma.membership.findMany({ where: { organizationId: id }, select: { userId: true } });
      await t.prisma.organization.delete({ where: { id } });
      await t.prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    } catch {
      /* best effort */
    }
  }
  await t.close();
});

// =============================================================================================================
describe('Members: last-OWNER protection and rank rules', () => {
  let org: TestOrg;
  let owner2: TestUser;
  let admin: TestUser;

  before(async () => {
    org = await createOrg('own');
    owner2 = await addUser(org.orgId, org.slug, 'OWNER', 'own2');
    admin = await addUser(org.orgId, org.slug, 'ADMIN', 'adm');
  });

  it('an ADMIN cannot demote, suspend or remove an OWNER', async () => {
    const ownerRole = await roleId('ADMIN');
    await t.http.patch(`/api/members/${org.membershipId}/role`).set(admin.session.auth).send({ roleId: ownerRole }).expect(403);
    await t.http.post(`/api/members/${org.membershipId}/suspend`).set(admin.session.auth).expect(403);
    await t.http.delete(`/api/members/${org.membershipId}`).set(admin.session.auth).expect(403);
  });

  it('nobody changes their own role', async () => {
    const res = await t.http.patch(`/api/members/${org.membershipId}/role`).set(org.session.auth).send({ roleId: await roleId('ADMIN') }).expect(403);
    assert.equal(res.body.code, 'CANNOT_CHANGE_OWN_ROLE');
  });

  it('with two owners one can be demoted; the last active OWNER can then not be removed, suspended or demoted', async () => {
    await t.http.patch(`/api/members/${owner2.membershipId}/role`).set(org.session.auth).send({ roleId: await roleId('ADMIN') }).expect(200);
    await invalidate(org.orgId);
    const removed = await t.http.delete(`/api/members/${org.membershipId}`).set(org.session.auth).expect(409);
    assert.equal(removed.body.code, 'LAST_OWNER');
    const suspended = await t.http.post(`/api/members/${org.membershipId}/suspend`).set(org.session.auth).expect(409);
    assert.equal(suspended.body.code, 'LAST_OWNER');
    assert.equal((await t.prisma.membership.findUniqueOrThrow({ where: { id: org.membershipId } })).status, 'ACTIVE');
  });
});

// =============================================================================================================
describe('Roles: permission matrix persistence', () => {
  let org: TestOrg;
  let roleIdCustom: string;
  const name = `Custom ${RUN}`;

  before(async () => {
    org = await createOrg('role');
  });

  it('persists exactly the permissions sent, and returns them in the matrix', async () => {
    const created = await t.http.post('/api/roles').set(org.session.auth).send({ name, description: 'x', permissions: ['contact:read', 'invoice:read', 'invoice:create'] }).expect(201);
    roleIdCustom = created.body.id;
    assert.deepEqual([...created.body.permissions].sort(), ['contact:read', 'invoice:create', 'invoice:read']);
    assert.equal(created.body.isSystem, false);

    const patched = await t.http.patch(`/api/roles/${roleIdCustom}`).set(org.session.auth).send({ permissions: ['contact:read', 'quote:read'] }).expect(200);
    assert.deepEqual([...patched.body.permissions].sort(), ['contact:read', 'quote:read']);
    const rows = await t.prisma.rolePermission.findMany({ where: { roleId: roleIdCustom }, include: { permission: true } });
    assert.deepEqual(rows.map((r) => r.permission.key).sort(), ['contact:read', 'quote:read']);
    const fetched = await t.http.get(`/api/roles/${roleIdCustom}`).set(org.session.auth).expect(200);
    assert.deepEqual([...fetched.body.permissions].sort(), ['contact:read', 'quote:read']);
  });

  it('a clone is an independent role; duplicate names are refused', async () => {
    const clone = await t.http.post('/api/roles').set(org.session.auth).send({ name: `${name} copy`, permissions: ['contact:read', 'quote:read'] }).expect(201);
    assert.notEqual(clone.body.id, roleIdCustom);
    await t.http.post('/api/roles').set(org.session.auth).send({ name, permissions: [] }).expect(409);
    await t.http.delete(`/api/roles/${clone.body.id}`).set(org.session.auth).expect(204);
  });

  it('system roles are read-only and unknown permission keys are rejected', async () => {
    const list = await t.http.get('/api/roles').set(org.session.auth).expect(200);
    const sys = list.body.find((r: { key: string }) => r.key === 'ADMIN');
    assert.equal(sys.isSystem, true);
    assert.equal((await t.http.patch(`/api/roles/${sys.id}`).set(org.session.auth).send({ name: 'Hacked' }).expect(409)).body.code, 'SYSTEM_ROLE_IMMUTABLE');
    assert.equal((await t.http.delete(`/api/roles/${sys.id}`).set(org.session.auth).expect(409)).body.code, 'SYSTEM_ROLE_IMMUTABLE');
    await t.http.post('/api/roles').set(org.session.auth).send({ name: `Bad ${RUN}`, permissions: ['nothing:here'] }).expect((r) => assert.ok(r.status >= 400 && r.status < 500));
  });

  it('a role in use cannot be deleted; an unused one can', async () => {
    const member = await addUser(org.orgId, org.slug, { roleId: roleIdCustom }, 'cust');
    assert.equal((await t.http.delete(`/api/roles/${roleIdCustom}`).set(org.session.auth).expect(409)).body.code, 'ROLE_IN_USE');
    await t.prisma.membership.delete({ where: { id: member.membershipId } });
    await t.http.delete(`/api/roles/${roleIdCustom}`).set(org.session.auth).expect(204);
  });
});

// =============================================================================================================
describe('API keys: secret shown once, hashed at rest', () => {
  let org: TestOrg;
  it('returns the plaintext key only on create; only sha256 is stored; revoked keys stop working', async () => {
    org = await createOrg('key');
    const created = await t.http.post('/api/api-keys').set(org.session.auth).send({ name: `k-${RUN}`, scopes: ['contact:read'] }).expect(201);
    const key: string = created.body.key;
    assert.match(key, /^670b_[0-9a-f]{8}_/);

    const list = await t.http.get('/api/api-keys').set(org.session.auth).expect(200);
    const row = list.body.find((k: { id: string }) => k.id === created.body.id);
    assert.ok(row);
    assert.equal(row.key, undefined);
    assert.equal(row.keyHash, undefined);
    assert.ok(!JSON.stringify(list.body).includes(key));

    const db = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: created.body.id } });
    assert.equal(db.keyHash, sha256(key));
    assert.ok(!JSON.stringify(db).includes(key));

    await t.http.get('/api/crm/contacts').set('x-api-key', key).expect(200);
    await t.http.delete(`/api/api-keys/${created.body.id}`).set(org.session.auth).expect(204);
    await t.http.get('/api/crm/contacts').set('x-api-key', key).expect(401);
  });

  it('scopes must be a subset of the creator permissions and non-empty', async () => {
    const viewer = await addUser(org.orgId, org.slug, 'STAFF', 'ro');
    await t.http.post('/api/api-keys').set(viewer.session.auth).send({ name: 'x', scopes: ['contact:read'] }).expect(403); // no api_key:manage
    await t.http.post('/api/api-keys').set(org.session.auth).send({ name: 'x', scopes: [] }).expect(400);
  });
});

// =============================================================================================================
describe('Payment gateways: secrets are write-only', () => {
  it('never returns credentials, on create, patch or list; ciphertext at rest does not contain the secret', async () => {
    const org = await createOrg('gw');
    const secret = `sk_test_${RUN}_SUPERSECRET`;
    const created = await t.http.post('/api/gateways').set(org.session.auth).send({ provider: 'STRIPE', displayName: `Stripe ${RUN}`, mode: 'TEST', isActive: true, credentials: { secretKey: secret, webhookSecret: `whsec_${RUN}` } }).expect(201);
    assert.equal(created.body.hasCredentials, true);
    assert.equal(created.body.credentialsCiphertext, undefined);
    assert.ok(!JSON.stringify(created.body).includes(secret));

    const patched = await t.http.patch(`/api/gateways/${created.body.id}`).set(org.session.auth).send({ isDefault: true, mode: 'LIVE' }).expect(200);
    assert.ok(!JSON.stringify(patched.body).includes(secret));
    assert.equal(patched.body.hasCredentials, true);

    const list = await t.http.get('/api/gateways').set(org.session.auth).expect(200);
    assert.ok(!JSON.stringify(list.body).includes(secret));
    assert.equal(list.body[0].hasCredentials, true);

    const row = await t.prisma.paymentGatewayConfig.findUniqueOrThrow({ where: { id: created.body.id } });
    assert.ok(row.credentialsCiphertext);
    assert.ok(!row.credentialsCiphertext!.includes(secret));
  });

  it('a role without payment_gateway:manage is refused', async () => {
    const org = await createOrg('gw2');
    const staff = await addUser(org.orgId, org.slug, 'STAFF', 'gwstaff');
    await t.http.post('/api/gateways').set(staff.session.auth).send({ provider: 'CASH', displayName: 'Cash' }).expect(403);
  });
});

// =============================================================================================================
describe('Webhooks: signing secret shown once, delivery retry', () => {
  it('returns the secret on create only, stores ciphertext, and retries a failed delivery once', async () => {
    const org = await createOrg('wh');
    const created = await t.http.post('/api/webhooks').set(org.session.auth).send({ url: 'http://localhost:9/hook', events: ['invoice.paid'], isActive: true }).expect(201);
    const secret: string = created.body.secret;
    assert.match(secret, /^whsec_/);

    for (const res of [await t.http.get('/api/webhooks').set(org.session.auth), await t.http.get(`/api/webhooks/${created.body.id}`).set(org.session.auth)]) {
      assert.ok(!JSON.stringify(res.body).includes(secret));
      assert.ok(!JSON.stringify(res.body).includes('secretCiphertext'));
    }
    const patched = await t.http.patch(`/api/webhooks/${created.body.id}`).set(org.session.auth).send({ description: 'd' }).expect(200);
    assert.equal(patched.body.secret, undefined);
    const row = await t.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: created.body.id } });
    assert.notEqual(row.secretCiphertext, secret);
    assert.ok(!row.secretCiphertext.includes(secret));

    await t.http.post('/api/webhooks').set(org.session.auth).send({ url: 'http://localhost:9/hook', events: ['not.an.event'] }).expect(400);

    const delivery = await t.prisma.webhookDelivery.create({ data: { organizationId: org.orgId, endpointId: created.body.id, eventId: `evt-${RUN}`, event: 'invoice.paid', payload: {}, status: 'EXHAUSTED', attempts: 8 } });
    const retry = await t.http.post(`/api/webhooks/deliveries/${delivery.id}/retry`).set(org.session.auth).expect(200);
    assert.equal(retry.body.status, 'PENDING');
    assert.equal((await t.http.post(`/api/webhooks/deliveries/${delivery.id}/retry`).set(org.session.auth).expect(409)).body.code, 'DELIVERY_NOT_RETRYABLE');

    // another organization cannot retry it
    const other = await createOrg('wh2');
    await t.http.post(`/api/webhooks/deliveries/${delivery.id}/retry`).set(other.session.auth).expect(404);
  });
});

// =============================================================================================================
describe('Taxes, currencies and numbering', () => {
  let org: TestOrg;
  before(async () => {
    org = await createOrg('tax');
  });

  it('keeps exactly one default tax rate', async () => {
    const mk = (b: object) => t.http.post('/api/tax-rates').set(org.session.auth).send(b);
    const a = (await mk({ name: `A ${RUN}`, ratePercent: '10', isDefault: true }).expect(201)).body;
    assert.equal(a.ratePercent, '10.0000');
    const b = (await mk({ name: `B ${RUN}`, ratePercent: '2.5', isDefault: true }).expect(201)).body;
    let list = (await t.http.get('/api/tax-rates').set(org.session.auth).expect(200)).body as { id: string; isDefault: boolean }[];
    assert.deepEqual(list.filter((r) => r.isDefault).map((r) => r.id), [b.id]);

    await t.http.patch(`/api/tax-rates/${a.id}`).set(org.session.auth).send({ isDefault: true }).expect(200);
    list = (await t.http.get('/api/tax-rates').set(org.session.auth).expect(200)).body;
    assert.deepEqual(list.filter((r) => r.isDefault).map((r) => r.id), [a.id]);
    assert.equal(await t.prisma.taxRate.count({ where: { organizationId: org.orgId, isDefault: true } }), 1);

    // concurrent "make default" requests still leave one
    await Promise.all([t.http.patch(`/api/tax-rates/${b.id}`).set(org.session.auth).send({ isDefault: true }), t.http.patch(`/api/tax-rates/${a.id}`).set(org.session.auth).send({ isDefault: true })]);
    assert.equal(await t.prisma.taxRate.count({ where: { organizationId: org.orgId, isDefault: true } }), 1);
  });

  it('validates: percent range, duplicate names, inactive default, deleting the default', async () => {
    const mk = (b: object) => t.http.post('/api/tax-rates').set(org.session.auth).send(b);
    await mk({ name: `Big ${RUN}`, ratePercent: '101' }).expect(400);
    await mk({ name: `Neg ${RUN}`, ratePercent: '-1' }).expect(400);
    await mk({ name: `Dec ${RUN}`, ratePercent: '1.23456' }).expect(400);
    await mk({ name: '', ratePercent: '5' }).expect(400);
    await mk({ name: `Dup ${RUN}`, ratePercent: '5' }).expect(201);
    assert.equal((await mk({ name: `Dup ${RUN}`, ratePercent: '6' }).expect(409)).body.code, 'TAX_RATE_EXISTS');
    assert.equal((await mk({ name: `Idle ${RUN}`, ratePercent: '5', isDefault: true, isActive: false }).expect(400)).body.code, 'DEFAULT_TAX_INACTIVE');
    const def = (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: org.orgId, isDefault: true } })).id;
    assert.equal((await t.http.delete(`/api/tax-rates/${def}`).set(org.session.auth).expect(409)).body.code, 'TAX_RATE_IS_DEFAULT');
    const other = (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: org.orgId, isDefault: false } })).id;
    await t.http.delete(`/api/tax-rates/${other}`).set(org.session.auth).expect(204);
  });

  it('is tenant isolated and permission checked', async () => {
    const other = await createOrg('tax2');
    assert.equal((await t.http.get('/api/tax-rates').set(other.session.auth).expect(200)).body.length, 0);
    const mine = (await t.prisma.taxRate.findFirstOrThrow({ where: { organizationId: org.orgId } })).id;
    await t.http.patch(`/api/tax-rates/${mine}`).set(other.session.auth).send({ name: 'x' }).expect(404);
    await t.http.delete(`/api/tax-rates/${mine}`).set(other.session.auth).expect(404);
    const staff = await addUser(org.orgId, org.slug, 'STAFF', 'taxstaff');
    await t.http.post('/api/tax-rates').set(staff.session.auth).send({ name: `S ${RUN}`, ratePercent: '1' }).expect(403);
  });

  it('exchange rates: create, duplicate, same currency, unknown currency, delete', async () => {
    const post = (b: object) => t.http.post('/api/exchange-rates').set(org.session.auth).send(b);
    const created = (await post({ fromCode: 'EUR', toCode: 'USD', rate: '1.08123456', effectiveDate: '2026-01-15' }).expect(201)).body;
    assert.equal(created.rate, '1.08123456');
    assert.equal((await post({ fromCode: 'EUR', toCode: 'USD', rate: '1.1', effectiveDate: '2026-01-15' }).expect(409)).body.code, 'RATE_EXISTS');
    assert.equal((await post({ fromCode: 'EUR', toCode: 'EUR', rate: '1', effectiveDate: '2026-01-15' }).expect(400)).body.code, 'SAME_CURRENCY');
    await post({ fromCode: 'EUR', toCode: 'ZZZ', rate: '1', effectiveDate: '2026-01-15' }).expect(400);
    await post({ fromCode: 'EUR', toCode: 'USD', rate: '0', effectiveDate: '2026-01-16' }).expect(400);
    const list = await t.http.get('/api/exchange-rates?fromCode=EUR').set(org.session.auth).expect(200);
    assert.equal(list.body.meta.total, 1);
    await t.http.delete(`/api/exchange-rates/${created.id}`).set(org.session.auth).expect(204);
    const cur = await t.http.get('/api/currencies').set(org.session.auth).expect(200);
    assert.ok(cur.body.some((c: { code: string }) => c.code === 'USD'));
  });

  it('numbering: configures format, only moves forward', async () => {
    const list = await t.http.get('/api/numbering').set(org.session.auth).expect(200);
    assert.ok(list.body.some((s: { key: string }) => s.key === 'INVOICE'));
    const res = await t.http.patch('/api/numbering/INVOICE').set(org.session.auth).send({ prefix: 'F-', padding: 4, nextNumber: 50, resetPeriod: 'YEARLY' }).expect(200);
    assert.equal(res.body.example, 'F-0050');
    assert.equal(res.body.resetPeriod, 'YEARLY');
    assert.equal((await t.http.patch('/api/numbering/INVOICE').set(org.session.auth).send({ nextNumber: 10 }).expect(409)).body.code, 'NUMBER_ALREADY_ISSUED');
    await t.http.patch('/api/numbering/INVOICE').set(org.session.auth).send({ padding: 99 }).expect(400);
    await t.http.patch('/api/numbering/lowercase').set(org.session.auth).send({ padding: 3 }).expect(400);
    await t.http.patch('/api/numbering/NOT_A_SEQUENCE').set(org.session.auth).send({ padding: 3 }).expect(404);
    const other = await createOrg('num');
    const untouched = await t.http.get('/api/numbering').set(other.session.auth).expect(200);
    assert.equal(untouched.body.find((s: { key: string }) => s.key === 'INVOICE').prefix, 'INV-');
  });
});

// =============================================================================================================
describe('Organization settings', () => {
  it('rejects a primary colour with insufficient contrast and reports the ratio', async () => {
    const org = await createOrg('brand');
    const res = await t.http.patch('/api/organization').set(org.session.auth).send({ brandPrimaryHex: '#FFFF00' }).expect(422);
    assert.equal(res.body.code, 'BRAND_CONTRAST_TOO_LOW');
    assert.ok(res.body.details.ratio < res.body.details.minimum);
    await t.http.patch('/api/organization').set(org.session.auth).send({ brandPrimaryHex: '#0B4F5C', invoiceFooter: 'Thanks' }).expect(200);
    await t.http.patch('/api/organization').set(org.session.auth).send({ timezone: 'Not/AZone' }).expect(400);
  });

  it('module toggles need organization:manage_modules; CORE is not toggleable', async () => {
    const org = await createOrg('mod');
    const admin = await addUser(org.orgId, org.slug, 'STAFF', 'modstaff');
    await t.http.patch('/api/organization/modules/POS').set(admin.session.auth).send({ enabled: true }).expect(403);
    await t.http.patch('/api/organization/modules/POS').set(org.session.auth).send({ enabled: true }).expect(200);
    await t.http.patch('/api/organization/modules/CORE').set(org.session.auth).send({ enabled: false }).expect(400);
  });
});

// =============================================================================================================
describe('Client portal: public surface', () => {
  let org: TestOrg;
  let client: TestUser;
  const clientEmail = () => client.email;

  before(async () => {
    org = await createOrg('pub', undefined, true);
    const contact = await t.prisma.contact.create({ data: { organizationId: org.orgId, name: `Cust ${RUN}`, isCustomer: true } });
    client = await addUser(org.orgId, org.slug, 'CLIENT', 'cl');
    await t.prisma.portalAccess.create({ data: { organizationId: org.orgId, contactId: contact.id, userId: client.userId } });
  });

  it('serves branding only, with no sensitive fields', async () => {
    await t.prisma.organization.update({ where: { id: org.orgId }, data: { email: 'secret@example.test', taxId: 'TAX-SECRET', addressLine1: 'Private street 1' } });
    const res = await t.http.get(`/api/public/portal/${org.slug}`).expect(200);
    assert.deepEqual(Object.keys(res.body).sort(), ['brandAccentHex', 'brandPrimaryHex', 'defaultLocale', 'logoUrl', 'name', 'portalEnabled', 'slug']);
    const text = JSON.stringify(res.body);
    for (const leak of ['secret@example.test', 'TAX-SECRET', 'Private street', org.orgId]) assert.ok(!text.includes(leak), `leaked ${leak}`);
  });

  it('is 404 when disabled, when the module is off, and for unknown slugs (same body)', async () => {
    const unknown = await t.http.get(`/api/public/portal/nope-${RUN}`).expect(404);
    await t.prisma.organization.update({ where: { id: org.orgId }, data: { portalEnabled: false } });
    await invalidate(org.orgId);
    const disabled = await t.http.get(`/api/public/portal/${org.slug}`).expect(404);
    assert.deepEqual(disabled.body.message, unknown.body.message.replace(`nope-${RUN}`, org.slug));
    await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: clientEmail(), password: PASSWORD }).expect(401);
    await t.prisma.organization.update({ where: { id: org.orgId }, data: { portalEnabled: true } });
    await t.prisma.organizationModule.updateMany({ where: { organizationId: org.orgId, module: 'CLIENT_PORTAL' }, data: { enabled: false } });
    await invalidate(org.orgId);
    await t.http.get(`/api/public/portal/${org.slug}`).expect(404);
    await t.prisma.organizationModule.updateMany({ where: { organizationId: org.orgId, module: 'CLIENT_PORTAL' }, data: { enabled: true } });
    await invalidate(org.orgId);
    await t.http.get(`/api/public/portal/${org.slug}`).expect(200);
  });

  it('public routes are rate limited', () => {
    for (const handler of ['branding', 'login']) {
      const keys = Reflect.getMetadataKeys((PublicPortalController.prototype as unknown as Record<string, object>)[handler]!) as string[];
      assert.ok(keys.some((k) => k.startsWith('THROTTLER:LIMIT')), `${handler} must carry @Throttle`);
      assert.equal(Reflect.getMetadata('isPublic', (PublicPortalController.prototype as unknown as Record<string, object>)[handler]!), true);
    }
  });

  it('signs a customer in, and every failure looks the same', async () => {
    const ok = await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: client.email, password: PASSWORD }).expect(200);
    assert.equal(ok.body.user.role, 'CLIENT');
    assert.equal(ok.body.organizationId, org.orgId);
    assert.ok(String(ok.headers['set-cookie']).includes('refresh_token='));

    const other = await createOrg('pub2', undefined, true);
    const otherClient = await addUser(other.orgId, other.slug, 'CLIENT', 'cl2');
    const bodies = [
      await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: client.email, password: 'WrongPass123' }).expect(401),
      await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: `ghost-${RUN}@example.test`, password: PASSWORD }).expect(401),
      await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: otherClient.email, password: PASSWORD }).expect(401), // CLIENT of ANOTHER org
      await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: org.email, password: PASSWORD }).expect(401), // staff of this org
    ];
    for (const b of bodies) {
      assert.equal(b.body.code, 'INVALID_CREDENTIALS');
      assert.equal(b.body.message, bodies[0]!.body.message);
    }
    await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: client.email }).expect(400);
    await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: 'not-an-email', password: 'x' }).expect(400);
    // the rejected staff login left no live session behind
    const staffTokens = await t.prisma.refreshToken.findMany({ where: { userId: org.userId, revokedAt: null, organizationId: org.orgId } });
    assert.ok(staffTokens.length <= 1, 'only the fixture login session exists');
  });
});

// =============================================================================================================
describe('Client portal: row-level and tenant isolation', () => {
  let a: TestOrg;
  let b: TestOrg;
  let cA1: TestUser;
  let cA2: TestUser;
  let cB: TestUser;
  let contactA1: string;
  let contactA2: string;
  const ids: Record<string, string> = {};
  const portalLogin = async (org: TestOrg, user: TestUser) => {
    const r = await t.http.post(`/api/public/portal/${org.slug}/login`).send({ email: user.email, password: PASSWORD }).expect(200);
    return { Authorization: `Bearer ${r.body.accessToken}` };
  };
  let hA1: { Authorization: string };
  let hA2: { Authorization: string };
  let hB: { Authorization: string };

  before(async () => {
    a = await createOrg('isoA', undefined, true);
    b = await createOrg('isoB', undefined, true);
    contactA1 = (await t.prisma.contact.create({ data: { organizationId: a.orgId, name: `A1 ${RUN}`, isCustomer: true } })).id;
    contactA2 = (await t.prisma.contact.create({ data: { organizationId: a.orgId, name: `A2 ${RUN}`, isCustomer: true } })).id;
    const contactB = (await t.prisma.contact.create({ data: { organizationId: b.orgId, name: `B ${RUN}`, isCustomer: true } })).id;
    cA1 = await addUser(a.orgId, a.slug, 'CLIENT', 'ca1');
    cA2 = await addUser(a.orgId, a.slug, 'CLIENT', 'ca2');
    cB = await addUser(b.orgId, b.slug, 'CLIENT', 'cb');
    await t.prisma.portalAccess.createMany({ data: [{ organizationId: a.orgId, contactId: contactA1, userId: cA1.userId }, { organizationId: a.orgId, contactId: contactA2, userId: cA2.userId }, { organizationId: b.orgId, contactId: contactB, userId: cB.userId }] });

    const inv = async (key: string, orgId: string, contactId: string, status: string, balance: string, dueOffsetDays = 10) => {
      const row = await t.prisma.invoice.create({
        data: { organizationId: orgId, number: `INV-${RUN}-${key}`, contactId, status: status as never, issueDate: new Date(), dueDate: new Date(Date.now() + dueOffsetDays * 86_400_000), currencyCode: 'USD', subtotal: balance, total: balance, balanceDue: balance },
      });
      ids[key] = row.id;
    };
    await inv('a1sent', a.orgId, contactA1, 'SENT', '100.0000');
    await inv('a1over', a.orgId, contactA1, 'OVERDUE', '40.5000', -5);
    await inv('a1paid', a.orgId, contactA1, 'PAID', '0.0000');
    await inv('a1draft', a.orgId, contactA1, 'DRAFT', '999.0000');
    await inv('a2sent', a.orgId, contactA2, 'SENT', '7.0000');
    await inv('bsent', b.orgId, contactB, 'SENT', '3.0000');
    await t.prisma.invoiceLine.create({ data: { invoiceId: ids.a1sent!, position: 1, description: 'Consulting', quantity: '1', unitPrice: '100', lineSubtotal: '100', lineTotal: '100' } });
    await t.prisma.payLink.create({ data: { organizationId: a.orgId, invoiceId: ids.a1sent!, token: `tok-${RUN}-a1sent-0123456789abcdef` } });
    await t.prisma.payLink.create({ data: { organizationId: a.orgId, invoiceId: ids.a1paid!, token: `tok-${RUN}-a1paid-0123456789abcdef` } });

    const quote = async (key: string, orgId: string, contactId: string, status: string) => {
      const row = await t.prisma.quote.create({ data: { organizationId: orgId, number: `QUO-${RUN}-${key}`, contactId, status: status as never, issueDate: new Date(), expiryDate: new Date(Date.now() + 20 * 86_400_000), currencyCode: 'USD', total: '55', subtotal: '55', publicToken: `qt-${RUN}-${key}-0123456789abcdefghij` } });
      ids[key] = row.id;
    };
    await quote('q1', a.orgId, contactA1, 'SENT');
    await quote('q1b', a.orgId, contactA1, 'SENT');
    await quote('q1draft', a.orgId, contactA1, 'DRAFT');
    await quote('q2', a.orgId, contactA2, 'SENT');

    const ticket = async (key: string, orgId: string, contactId: string, status = 'OPEN') => {
      const row = await t.prisma.ticket.create({
        data: {
          organizationId: orgId, number: `TCK-${RUN}-${key}`, subject: `Subject ${key}`, status: status as never, contactId,
          messages: { create: [{ authorType: 'CONTACT', body: `public ${key}`, isInternal: false }, { authorType: 'AGENT', body: `INTERNAL NOTE ${key}`, isInternal: true }, { authorType: 'AGENT', body: `agent reply ${key}`, isInternal: false }] },
        },
      });
      ids[key] = row.id;
    };
    await ticket('t1', a.orgId, contactA1);
    await ticket('t1closed', a.orgId, contactA1, 'CLOSED');
    await ticket('t2', a.orgId, contactA2);
    await ticket('tb', b.orgId, contactB);

    [hA1, hA2, hB] = await Promise.all([portalLogin(a, cA1), portalLogin(a, cA2), portalLogin(b, cB)]);
  });

  it('the dashboard only counts the caller\'s own contact', async () => {
    const d = (await t.http.get('/api/portal/dashboard').set(hA1).expect(200)).body;
    assert.deepEqual(d.balances, [{ currencyCode: 'USD', amount: '140.5000', invoices: 2 }]);
    assert.deepEqual(d.overdue, [{ currencyCode: 'USD', amount: '40.5000', invoices: 1 }]);
    assert.equal(d.openQuotes, 2);
    assert.equal(d.openTickets, 1);
    assert.ok(d.recentInvoices.every((i: { number: string }) => !i.number.endsWith('a2sent') && !i.number.endsWith('a1draft')));
    const d2 = (await t.http.get('/api/portal/dashboard').set(hA2).expect(200)).body;
    assert.deepEqual(d2.balances, [{ currencyCode: 'USD', amount: '7.0000', invoices: 1 }]);
  });

  it('invoices: own non-draft only; other contacts, other organizations and drafts are 404', async () => {
    const list = (await t.http.get('/api/portal/invoices?pageSize=100').set(hA1).expect(200)).body;
    assert.deepEqual(list.items.map((i: { id: string }) => i.id).sort(), [ids.a1sent, ids.a1over, ids.a1paid].sort());
    assert.ok(!JSON.stringify(list).includes('999.0000'));
    await t.http.get('/api/portal/invoices?status=DRAFT').set(hA1).expect(400); // DRAFT is not a filterable status for customers
    assert.equal((await t.http.get('/api/portal/invoices?open=true').set(hA1).expect(200)).body.items.length, 2);

    for (const [h, key] of [[hA1, 'a2sent'], [hA1, 'a1draft'], [hA1, 'bsent'], [hA2, 'a1sent'], [hB, 'a1sent'], [hB, 'a2sent']] as const) {
      await t.http.get(`/api/portal/invoices/${ids[key]}`).set(h).expect(404);
      await t.http.get(`/api/portal/invoices/${ids[key]}/pdf`).set(h).expect(404);
    }
    const own = (await t.http.get(`/api/portal/invoices/${ids.a1sent}`).set(hA1).expect(200)).body;
    assert.equal(own.lines.length, 1);
    assert.equal(own.payToken, `tok-${RUN}-a1sent-0123456789abcdef`, 'open invoice can be paid with its pay link');
    assert.equal(own.payable, true);
    const paid = (await t.http.get(`/api/portal/invoices/${ids.a1paid}`).set(hA1).expect(200)).body;
    assert.equal(paid.payToken, null, 'a paid invoice offers no pay link');
    assert.equal(own.createdById, undefined);
    assert.equal(own.journalEntryId, undefined);
  });

  it('invoice PDF download works for the owner', async () => {
    const res = await t.http.get(`/api/portal/invoices/${ids.a1sent}/pdf`).set(hA1).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    assert.match(String(res.headers['content-type']), /application\/pdf/);
    assert.equal((res.body as Buffer).subarray(0, 4).toString(), '%PDF');
  });

  it('quotes: own sent quotes only; accept and decline are scoped and final', async () => {
    const list = (await t.http.get('/api/portal/quotes').set(hA1).expect(200)).body;
    assert.deepEqual(list.items.map((q: { id: string }) => q.id).sort(), [ids.q1, ids.q1b].sort());
    for (const [h, key] of [[hA1, 'q2'], [hA1, 'q1draft'], [hA2, 'q1'], [hB, 'q1']] as const) {
      await t.http.get(`/api/portal/quotes/${ids[key]}`).set(h).expect(404);
      await t.http.post(`/api/portal/quotes/${ids[key]}/accept`).set(h).expect(404);
      await t.http.post(`/api/portal/quotes/${ids[key]}/decline`).set(h).expect(404);
    }
    assert.equal((await t.prisma.quote.findUniqueOrThrow({ where: { id: ids.q2! } })).status, 'SENT', 'a foreign accept attempt changed nothing');
    const viewed = (await t.http.get(`/api/portal/quotes/${ids.q1}`).set(hA1).expect(200)).body;
    assert.equal(viewed.status, 'VIEWED');
    assert.equal(viewed.publicToken, undefined);
    assert.equal((await t.http.post(`/api/portal/quotes/${ids.q1}/accept`).set(hA1).expect(200)).body.status, 'ACCEPTED');
    assert.equal((await t.http.post(`/api/portal/quotes/${ids.q1}/accept`).set(hA1).expect(200)).body.status, 'ACCEPTED', 'idempotent');
    assert.equal((await t.http.post(`/api/portal/quotes/${ids.q1}/decline`).set(hA1).expect(409)).body.code, 'QUOTE_FINAL');
    assert.equal((await t.http.post(`/api/portal/quotes/${ids.q1b}/decline`).set(hA1).expect(200)).body.status, 'DECLINED');
  });

  it('statement: own contact only', async () => {
    const own = (await t.http.get(`/api/portal/statement?contactId=${contactA1}`).set(hA1).expect(200)).body;
    assert.equal(own.contact.id, contactA1);
    await t.http.get(`/api/portal/statement?contactId=${contactA2}`).set(hA1).expect(404);
    await t.http.get(`/api/portal/statement?contactId=${contactA1}`).set(hB).expect(404);
    await t.http.get(`/api/portal/statement?from=2026-02-01&to=2026-01-01`).set(hA1).expect(400);
  });

  it('tickets: own only, internal notes never visible, replies scoped, closed tickets refuse replies', async () => {
    const list = (await t.http.get('/api/portal/tickets').set(hA1).expect(200)).body;
    assert.deepEqual(list.items.map((x: { id: string }) => x.id).sort(), [ids.t1, ids.t1closed].sort());
    const detail = (await t.http.get(`/api/portal/tickets/${ids.t1}`).set(hA1).expect(200)).body;
    assert.equal(detail.messages.length, 2);
    assert.ok(!JSON.stringify(detail).includes('INTERNAL NOTE'));
    for (const [h, key] of [[hA1, 't2'], [hA1, 'tb'], [hA2, 't1'], [hB, 't1']] as const) {
      await t.http.get(`/api/portal/tickets/${ids[key]}`).set(h).expect(404);
      await t.http.post(`/api/portal/tickets/${ids[key]}/messages`).set(h).send({ message: 'hello there' }).expect(404);
    }
    const replied = (await t.http.post(`/api/portal/tickets/${ids.t1}/messages`).set(hA1).send({ message: 'Thanks, still broken' }).expect(201)).body;
    assert.equal(replied.messages.at(-1).body, 'Thanks, still broken');
    assert.equal((await t.http.post(`/api/portal/tickets/${ids.t1closed}/messages`).set(hA1).send({ message: 'hello again' }).expect(409)).body.code, 'TICKET_CLOSED');
    await t.http.post(`/api/portal/tickets/${ids.t1}/messages`).set(hA1).send({ message: '' }).expect(400);

    const created = (await t.http.post('/api/portal/tickets').set(hA1).send({ subject: `New ${RUN}`, message: 'Please help me' }).expect(201)).body;
    assert.equal(created.contactId, contactA1);
    const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(row.organizationId, a.orgId);
    assert.equal(row.source, 'PORTAL');
    await t.http.post('/api/portal/tickets').set(hA1).send({ subject: 'Spoof', message: 'for someone else', contactId: contactA2 }).expect(404);
    await t.http.post('/api/portal/tickets').set(hA1).send({ subject: 'x', message: 'y' }).expect(400);
  });

  it('profile: own name only; staff and unauthenticated callers are refused', async () => {
    const me = (await t.http.get('/api/portal/me').set(hA1).expect(200)).body;
    assert.deepEqual(me.contacts.map((c: { id: string }) => c.id), [contactA1]);
    assert.equal(me.user.id, cA1.userId);
    const upd = (await t.http.patch('/api/portal/me').set(hA1).send({ name: `Renamed ${RUN}`, locale: 'pt' }).expect(200)).body;
    assert.equal(upd.user.name, `Renamed ${RUN}`);
    assert.notEqual((await t.prisma.user.findUniqueOrThrow({ where: { id: cA2.userId } })).name, `Renamed ${RUN}`);
    await t.http.patch('/api/portal/me').set(hA1).send({ name: 'x' }).expect(400);

    await t.http.get('/api/portal/me').expect(401);
    await t.http.get('/api/portal/invoices').set(a.session.auth).expect(403); // OWNER has no portal permissions
    await t.http.get('/api/portal/dashboard').set(demoOwner.auth).expect(403);
  });

  it('a customer token cannot reach backoffice data, and the portal stops when the module is switched off', async () => {
    await t.http.get('/api/invoices').set(hA1).expect(403);
    await t.http.get('/api/crm/contacts').set(hA1).expect(403);
    await t.prisma.organizationModule.updateMany({ where: { organizationId: a.orgId, module: 'CLIENT_PORTAL' }, data: { enabled: false } });
    await invalidate(a.orgId);
    assert.equal((await t.http.get('/api/portal/dashboard').set(hA1).expect(403)).body.code, 'MODULE_DISABLED');
    await t.prisma.organizationModule.updateMany({ where: { organizationId: a.orgId, module: 'CLIENT_PORTAL' }, data: { enabled: true } });
    await invalidate(a.orgId);
    await t.http.get('/api/portal/dashboard').set(hA1).expect(200);
  });

  it('removing a customer unlinks their data scope', async () => {
    await t.prisma.portalAccess.deleteMany({ where: { userId: cA2.userId } });
    const d = (await t.http.get('/api/portal/dashboard').set(hA2).expect(200)).body;
    assert.deepEqual(d.balances, []);
    assert.equal((await t.http.get('/api/portal/invoices').set(hA2).expect(200)).body.items.length, 0);
  });
});
