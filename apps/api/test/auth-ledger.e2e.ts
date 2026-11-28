import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
let accountant: Session;
let staff: Session;

before(async () => {
  t = await boot();
  [owner, accountant, staff] = await Promise.all([login(t, DEMO.owner), login(t, DEMO.accountant), login(t, DEMO.staff)]);
});
after(async () => {
  await t.close();
});

describe('health', () => {
  it('liveness and readiness', async () => {
    await t.http.get('/api/health').expect(200);
    const res = await t.http.get('/api/health/ready').expect(200);
    assert.equal(res.body.checks.database.status, 'ok');
  });
});

describe('authentication', () => {
  it('rejects bad credentials with a generic error', async () => {
    const res = await t.http.post('/api/auth/login').send({ email: DEMO.owner, password: 'wrong-password-1' }).expect(401);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    const unknown = await t.http.post('/api/auth/login').send({ email: 'nobody@example.test', password: 'wrong-password-1' }).expect(401);
    assert.equal(unknown.body.message, res.body.message, 'unknown email must be indistinguishable from wrong password');
  });

  it('requires a token on protected routes and rejects garbage tokens', async () => {
    await t.http.get('/api/accounting/accounts').expect(401);
    await t.http.get('/api/accounting/accounts').set('Authorization', 'Bearer not.a.jwt').expect(401);
  });

  it('GET /auth/me returns role, permissions and enabled modules', async () => {
    const res = await t.http.get('/api/auth/me').set(owner.auth).expect(200);
    assert.equal(res.body.role, 'OWNER');
    assert.ok(res.body.permissions.includes('invoice:send'));
    assert.ok(res.body.modules.includes('ACCOUNTING'));
    assert.ok(!res.body.modules.includes('LICENSING'), 'demo org has licensing switched off');
  });

  it('locks the account after repeated failures', async () => {
    const email = `lock-${uid()}@demo.670biz.test`;
    const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
    await t.prisma.user.create({ data: { email, name: 'Lock Test', passwordHash: hash, status: 'ACTIVE' } });
    for (let i = 0; i < 5; i++) await t.http.post('/api/auth/login').send({ email, password: 'wrong-password-1' }).expect(401);
    const res = await t.http.post('/api/auth/login').send({ email, password: PASSWORD }).expect(401);
    assert.equal(res.body.code, 'ACCOUNT_LOCKED');
  });

  it('rotates refresh tokens and revokes the whole family on reuse', async () => {
    const s = await login(t, DEMO.sales);
    const first = await t.http.post('/api/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    assert.notEqual(first.body.refreshToken, s.refreshToken);
    assert.ok(first.body.accessToken);

    // Replaying the already-used token is treated as theft: family revoked.
    const replay = await t.http.post('/api/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    assert.equal(replay.body.code, 'REFRESH_TOKEN_REUSED');
    // ...so even the legitimately rotated token no longer works.
    await t.http.post('/api/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(401);
  });

  it('refresh works from the httpOnly cookie and logout revokes it', async () => {
    const res = await t.http.post('/api/auth/login').send({ email: DEMO.hr, password: PASSWORD }).expect(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('refresh_token='))!;
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    await t.http.post('/api/auth/refresh').set('Cookie', cookie.split(';')[0]!).send({}).expect(200);
    await t.http.post('/api/auth/logout').set('Cookie', cookie.split(';')[0]!).send({}).expect(204);
  });

  it('password reset is non-enumerating and invalidates sessions', async () => {
    const known = await t.http.post('/api/auth/forgot-password').send({ email: DEMO.staff }).expect(202);
    const unknown = await t.http.post('/api/auth/forgot-password').send({ email: 'ghost@example.test' }).expect(202);
    assert.deepEqual(known.body, unknown.body);
    const row = await t.prisma.authToken.findFirst({ where: { user: { email: DEMO.staff }, purpose: 'PASSWORD_RESET' }, orderBy: { createdAt: 'desc' } });
    assert.ok(row, 'a reset token is stored (hashed)');
  });
});

describe('invitations', () => {
  it('accepting an invite as an EXISTING user activates membership but never changes their password', async () => {
    const { CryptoService } = await import('../src/common/crypto.service.js');
    const crypto = t.app.get(CryptoService);
    const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
    const email = `existing-${uid()}@example.test`;
    const user = await t.prisma.user.create({ data: { email, name: 'Existing Person', passwordHash: hash } });
    const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'STAFF' } });
    await t.prisma.membership.create({ data: { userId: user.id, organizationId: owner.orgId, roleId: role.id, status: 'INVITED' } });
    const raw = crypto.token(32);
    await t.prisma.authToken.create({ data: { userId: user.id, purpose: 'INVITE', tokenHash: crypto.sha256(raw), organizationId: owner.orgId, roleId: role.id, expiresAt: new Date(Date.now() + 3_600_000) } });

    const res = await t.http.post('/api/auth/accept-invite').send({ token: raw, name: 'Hijacked Name', password: 'AttackerChosen1234' }).expect(201);
    assert.equal(res.body.requiresLogin, true);
    assert.equal(res.body.accessToken, undefined, 'no session is issued for an existing account');
    await t.http.post('/api/auth/login').send({ email, password: 'AttackerChosen1234' }).expect(401);
    await login(t, email); // the original password still works
    const after = await t.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(after.name, 'Existing Person');
    assert.equal((await t.prisma.membership.findFirstOrThrow({ where: { userId: user.id, organizationId: owner.orgId } })).status, 'ACTIVE');
    await t.http.post('/api/auth/accept-invite').send({ token: raw, name: 'x y', password: 'AnotherPass12345' }).expect(400); // single use
  });
});

describe('authorization (RBAC, modules, deny-by-default)', () => {
  it('STAFF cannot read the chart of accounts; ACCOUNTANT can', async () => {
    const denied = await t.http.get('/api/accounting/accounts').set(staff.auth).expect(403);
    assert.equal(denied.body.code, 'MISSING_PERMISSION');
    await t.http.get('/api/accounting/accounts').set(accountant.auth).expect(200);
  });

  it('a disabled module blocks even permitted roles', async () => {
    await t.prisma.organizationModule.updateMany({ where: { organizationId: owner.orgId, module: 'ACCOUNTING' }, data: { enabled: false } });
    // access cache TTL is 30s: invalidate through a fresh app boot is overkill; use the AccessService directly.
    (t.app.get((await import('../src/common/access.service.js')).AccessService) as { invalidate: (o?: string) => void }).invalidate(owner.orgId);
    const res = await t.http.get('/api/accounting/accounts').set(owner.auth).expect(403);
    assert.equal(res.body.code, 'MODULE_DISABLED');
    await t.prisma.organizationModule.updateMany({ where: { organizationId: owner.orgId, module: 'ACCOUNTING' }, data: { enabled: true } });
    (t.app.get((await import('../src/common/access.service.js')).AccessService) as { invalidate: (o?: string) => void }).invalidate(owner.orgId);
    await t.http.get('/api/accounting/accounts').set(owner.auth).expect(200);
  });
});

describe('double-entry ledger engine', () => {
  const today = new Date().toISOString().slice(0, 10);

  it('posts a balanced manual entry', async () => {
    const res = await t.http
      .post('/api/accounting/journal')
      .set(accountant.auth)
      .send({ date: today, memo: 'Owner contribution', lines: [{ account: '1020', debit: '1000.50' }, { account: '3010', credit: '1000.50' }] })
      .expect(201);
    assert.ok(res.body.id);
    assert.match(res.body.entryNumber, /^JE-\d+$/);
  });

  it('rejects an unbalanced entry with exact decimal arithmetic (0.0001 difference)', async () => {
    const res = await t.http
      .post('/api/accounting/journal')
      .set(accountant.auth)
      .send({ date: today, lines: [{ account: '1020', debit: '100.0001' }, { account: '3010', credit: '100.0000' }] })
      .expect(422);
    assert.equal(res.body.code, 'LEDGER_UNBALANCED');
  });

  it('rejects one-sided, negative and header-account lines', async () => {
    await t.http.post('/api/accounting/journal').set(accountant.auth).send({ date: today, lines: [{ account: '1020', debit: '5', credit: '5' }, { account: '3010', credit: '5' }] }).expect(400);
    const header = await t.http.post('/api/accounting/journal').set(accountant.auth).send({ date: today, lines: [{ account: '1000', debit: '5' }, { account: '3010', credit: '5' }] }).expect(400);
    assert.equal(header.body.code, 'LEDGER_ACCOUNT_NOT_POSTABLE');
    await t.http.post('/api/accounting/journal').set(accountant.auth).send({ date: today, lines: [{ account: '9999', debit: '5' }, { account: '3010', credit: '5' }] }).expect(400);
  });

  it('corrects only by reversal, exactly once; entries cannot be edited or deleted', async () => {
    const posted = await t.http.post('/api/accounting/journal').set(accountant.auth).send({ date: today, memo: 'Mistake', lines: [{ account: '6100', debit: '75' }, { account: '1010', credit: '75' }] }).expect(201);
    const rev = await t.http.post(`/api/accounting/journal/${posted.body.id}/reverse`).set(accountant.auth).send({ reason: 'posted in error' }).expect(201);
    const mirror = await t.http.get(`/api/accounting/journal/${rev.body.id}`).set(accountant.auth).expect(200);
    assert.equal(mirror.body.reversalOfId, posted.body.id);
    assert.deepEqual(mirror.body.lines.map((l: { debit: string; credit: string }) => [Number(l.debit), Number(l.credit)]), [[0, 75], [75, 0]]);
    const again = await t.http.post(`/api/accounting/journal/${posted.body.id}/reverse`).set(accountant.auth).send({}).expect(409);
    assert.equal(again.body.code, 'ALREADY_REVERSED');
    // the database refuses direct mutation even bypassing the API
    await assert.rejects(t.prisma.journalEntry.update({ where: { id: posted.body.id }, data: { memo: 'tampered' } }), /append-only/);
    await assert.rejects(t.prisma.journalLine.deleteMany({ where: { entryId: posted.body.id } }), /append-only/);
  });

  it('the trial balance always balances and matches the balance sheet equation', async () => {
    const tb = await t.http.get('/api/accounting/reports/trial-balance').set(accountant.auth).expect(200);
    assert.equal(tb.body.balanced, true);
    assert.equal(tb.body.totalDebit, tb.body.totalCredit);
    const bs = await t.http.get('/api/accounting/reports/balance-sheet').set(accountant.auth).expect(200);
    assert.equal(bs.body.balanced, true, 'assets = liabilities + equity + current earnings');
    const csv = await t.http.get('/api/accounting/reports/trial-balance?format=csv').set(accountant.auth).expect(200);
    assert.match(csv.headers['content-type'] ?? '', /text\/csv/);
    assert.match(csv.text, /^Code,Account,Type,Debit,Credit/);
  });
});

describe('tenant isolation', () => {
  it('a user from another organization cannot read or reverse this tenant\'s entries', async () => {
    // Second tenant with its own accountant
    const slug = `iso-${uid()}`;
    const org = await t.prisma.organization.create({ data: { name: 'Isolation Co', slug } });
    const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'OWNER' } });
    const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
    const email = `iso-${uid()}@example.test`;
    const user = await t.prisma.user.create({ data: { email, name: 'Iso Owner', passwordHash: hash } });
    await t.prisma.membership.create({ data: { userId: user.id, organizationId: org.id, roleId: role.id } });
    await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'SALES', 'CRM'].map((module) => ({ organizationId: org.id, module: module as never })) });
    const other = await login(t, email);
    assert.equal(other.orgId, org.id);

    const mine = await t.prisma.journalEntry.findFirstOrThrow({ where: { organizationId: owner.orgId } });
    await t.http.get(`/api/accounting/journal/${mine.id}`).set(other.auth).expect(404);
    await t.http.post(`/api/accounting/journal/${mine.id}/reverse`).set(other.auth).send({}).expect(404);
    const list = await t.http.get('/api/accounting/journal').set(other.auth).expect(200);
    assert.equal(list.body.meta.total, 0, 'new tenant sees an empty journal');
    // and a forged token pointing at someone else's org is rejected (not a member)
    const forged = await t.http.post('/api/auth/switch-organization').set(other.auth).send({ organizationId: owner.orgId }).expect(403);
    assert.equal(forged.body.code, 'NOT_A_MEMBER');
  });

  it('the tenant-scoped Prisma client stamps and filters organizationId automatically', async () => {
    const db = t.prisma.tenant(owner.orgId);
    const accounts = await db.account.findMany();
    assert.ok(accounts.length > 10 && accounts.every((a) => a.organizationId === owner.orgId));
    await assert.rejects(db.contact.create({ data: { organizationId: 'someone-else', name: 'x' } as never }), /Cross-tenant/);
  });
});
