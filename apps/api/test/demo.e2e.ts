import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DEMO_ORG_SLUG, DEMO_VIEWER_EMAIL, DEMO_VIEWER_ROLE } from '@670biz/shared';
import { boot, DEMO, login, PASSWORD, type TestApp } from './helpers.js';

// Must be set before the app boots (the environment is read once, at boot).
process.env.PUBLIC_DEMO_ENABLED = 'true';

/** The public, read-only shared demo ("Try demo" on the website). */
let t: TestApp;
let demoAuth: { Authorization: string };
let me: { role: string; organizationId: string; permissions: string[]; organizations: { slug: string; role: string }[] };

before(async () => {
  t = await boot();
  const res = await t.http.post('/api/auth/demo').expect(200);
  demoAuth = { Authorization: `Bearer ${res.body.accessToken as string}` };
  me = res.body.user;
});
after(async () => {
  await t.close();
});

describe('public demo (enabled)', () => {
  it('reports itself as available and signs in without any credentials', async () => {
    assert.equal((await t.http.get('/api/auth/demo').expect(200)).body.enabled, true);
    assert.equal(me.role, DEMO_VIEWER_ROLE);
    assert.deepEqual(me.organizations.map((o) => o.slug), [DEMO_ORG_SLUG]);
    assert.ok(me.permissions.length > 20, 'the demo can see the business modules');
  });

  it('holds read permissions only, and none for people, access control, integrations or logs', () => {
    assert.ok(me.permissions.every((p) => p.endsWith(':read')), `write permission found: ${me.permissions.filter((p) => !p.endsWith(':read')).join(', ')}`);
    for (const hidden of ['user:read', 'role:read', 'api_key:read', 'webhook:read', 'activity_log:read', 'email_log:read', 'platform:manage_tenants']) {
      assert.ok(!me.permissions.includes(hidden), hidden);
    }
  });

  it('can browse the demo company', async () => {
    await t.http.get('/api/dashboard').set(demoAuth).expect(200);
    const contacts = await t.http.get('/api/crm/contacts').set(demoAuth).expect(200);
    assert.ok(contacts.body.items.length > 0, 'the demo organization has sample customers');
    await t.http.get('/api/auth/me').set(demoAuth).expect(200);
  });

  it('refuses every write with DEMO_READ_ONLY, including routes that skip tenant resolution', async () => {
    const writes: [string, string, object?][] = [
      ['post', '/api/crm/contacts', { name: 'Hacker Lda', type: 'COMPANY' }],
      ['post', '/api/accounting/journal', { date: '2026-01-01', lines: [] }],
      ['patch', '/api/organization', { name: 'Defaced' }],
      ['delete', '/api/crm/contacts/nope'],
      ['post', '/api/auth/logout-all', {}],
      ['post', '/api/auth/change-password', { currentPassword: 'x', newPassword: 'Zq7!Another-Pass1' }],
      ['post', '/api/auth/switch-organization', { organizationId: 'x' }],
    ];
    for (const [method, url, body] of writes) {
      const res = await (t.http as never as Record<string, (u: string) => { set: (h: object) => { send: (b?: object) => Promise<{ status: number; body: { code: string } }> } }>)[method]!(url).set(demoAuth).send(body);
      assert.equal(res.status, 403, `${method.toUpperCase()} ${url}`);
      assert.equal(res.body.code, 'DEMO_READ_ONLY', `${method.toUpperCase()} ${url}`);
    }
  });

  it('cannot read people, access control, integrations or logs', async () => {
    for (const url of ['/api/api-keys', '/api/webhooks']) {
      assert.equal((await t.http.get(url).set(demoAuth).expect(403)).body.code, 'MISSING_PERMISSION', url);
    }
  });

  it('has no password: the account cannot be entered through the normal login', async () => {
    for (const password of [PASSWORD, 'anything-at-all-1', '']) {
      await t.http.post('/api/auth/login').send({ email: DEMO_VIEWER_EMAIL, password: password || 'x' }).expect(401);
    }
  });

  it('does not affect the regular demo staff, who can still write', async () => {
    const owner = await login(t, DEMO.owner);
    const created = await t.http.post('/api/crm/contacts').set(owner.auth).send({ name: `Demo guard check ${Date.now()}`, type: 'COMPANY', isCustomer: true }).expect(201);
    await t.http.delete(`/api/crm/contacts/${created.body.id}`).set(owner.auth).expect(204);
  });
});
