import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { NumberingService } from '../src/common/numbering.service.js';
import { todayStr } from '../src/common/pagination.js';
import { QueueService } from '../src/queues/queue.service.js';
import { postToVettedTarget } from '../src/webhooks/url-guard.js';
import { WorkerProcessors } from '../src/workers/processors.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

/** Regression tests from the core API / shared packages code review. */
let t: TestApp;
let owner: Session;
const RUN = `cr${uid()}`;
const createdOrgs: string[] = [];
const createdKeys: string[] = [];

before(async () => {
  t = await boot();
  owner = await login(t, DEMO.owner);
});
after(async () => {
  for (const id of createdKeys) await t.http.delete(`/api/api-keys/${id}`).set(owner.auth);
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

async function freshOrg(label: string) {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} ${RUN}`, slug, brandPrimaryHex: '#0B4F5C' } });
  createdOrgs.push(org.id);
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'SALES', 'CRM'].map((module) => ({ organizationId: org.id, module: module as never })) });
  const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} owner`, passwordHash: hash } });
  const role = await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'OWNER' } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: org.id, roleId: role.id } });
  return { org, user, email, session: await login(t, email, PASSWORD, slug) };
}

describe('login lockout', () => {
  it('counts parallel failed attempts atomically (no lockout bypass by concurrency)', async () => {
    const email = `race-${uid()}@example.test`;
    const hash = (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!;
    await t.prisma.user.create({ data: { email, name: 'Race Test', passwordHash: hash, status: 'ACTIVE' } });
    await Promise.all(Array.from({ length: 8 }, () => t.http.post('/api/auth/login').send({ email, password: 'wrong-password-1' })));
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    assert.ok(row.failedLoginCount >= 5, `8 failed attempts must be counted (got ${row.failedLoginCount})`);
    const res = await t.http.post('/api/auth/login').send({ email, password: PASSWORD }).expect(401);
    assert.equal(res.body.code, 'ACCOUNT_LOCKED');
  });
});

describe('malformed input never becomes a 500', () => {
  it('a refresh_token cookie with invalid percent-encoding is rejected as 401 / 204, not 500', async () => {
    const bad = await t.http.post('/api/auth/refresh').set('Cookie', 'refresh_token=%E0%A4%A').send({}).expect(401);
    assert.equal(bad.body.code, 'INVALID_REFRESH_TOKEN');
    await t.http.post('/api/auth/logout').set('Cookie', 'refresh_token=%E0%A4%A').send({}).expect(204);
  });

  it('calendar dates that do not exist are rejected instead of rolling over (2026-02-30 is not March 2)', async () => {
    for (const d of ['2026-02-30', '2026-04-31', '2026-13-01']) {
      await t.http.get(`/api/logs/activity?from=${d}`).set(owner.auth).expect(400);
    }
    await t.http.get('/api/logs/activity?from=2026-02-28&to=2026-03-01').set(owner.auth).expect(200);
    await t.http.get('/api/logs/activity?from=2028-02-29').set(owner.auth).expect(200); // leap day
  });
});

describe('numeric overflow', () => {
  it('an amount beyond the column precision is a 4xx VALUE_OUT_OF_RANGE, not a 500 (and leaks no SQL)', async () => {
    const { session } = await freshOrg('ovf');
    const res = await t.http.post('/api/exchange-rates').set(session.auth).send({ fromCode: 'EUR', toCode: 'USD', rate: '99999999999999999999', effectiveDate: '2026-01-15' });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.code, 'VALUE_OUT_OF_RANGE');
    assert.ok(!/numeric|22003|prisma|column|exchangerate/i.test(JSON.stringify(res.body)), JSON.stringify(res.body));
  });
});

describe('business date helpers', () => {
  it('todayStr() is the calendar date in the organization time zone (Asia/Dili by default), not the UTC date', () => {
    const lateUtc = new Date('2026-03-31T16:30:00Z'); // 01:30 on 1 April in Dili (UTC+9)
    assert.equal(lateUtc.toISOString().slice(0, 10), '2026-03-31');
    assert.equal(todayStr(undefined, lateUtc), '2026-04-01');
    assert.equal(todayStr('Asia/Dili', lateUtc), '2026-04-01');
    assert.equal(todayStr('UTC', lateUtc), '2026-03-31');
    assert.equal(todayStr('America/Los_Angeles', lateUtc), '2026-03-31');
    assert.equal(todayStr('Pacific/Kiritimati', new Date('2026-03-31T10:30:00Z')), '2026-04-01'); // UTC+14
    assert.equal(todayStr('Not/AZone', lateUtc), '2026-04-01', 'an unknown zone falls back to the default instead of throwing');
    assert.match(todayStr(), /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('organization profile', () => {
  it('website must be an http(s) URL (no javascript: / data: links)', async () => {
    const { session } = await freshOrg('web');
    await t.http.patch('/api/organization').set(session.auth).send({ website: 'javascript:alert(1)' }).expect(400);
    await t.http.patch('/api/organization').set(session.auth).send({ website: 'data:text/html,<script>1</script>' }).expect(400);
    const ok = await t.http.patch('/api/organization').set(session.auth).send({ website: 'https://example.com/about' }).expect(200);
    assert.equal(ok.body.website, 'https://example.com/about');
  });
});

describe('document numbering', () => {
  it('switching a used sequence to YEARLY/MONTHLY keeps counting instead of restarting at 1', async () => {
    const numbering = t.app.get(NumberingService);
    const key = `RV_${RUN.toUpperCase()}`;
    const orgId = owner.orgId;
    try {
      assert.match(await numbering.next(t.prisma, orgId, key), /-00001$/);
      assert.match(await numbering.next(t.prisma, orgId, key), /-00002$/);
      await t.prisma.numberSequence.update({ where: { organizationId_key: { organizationId: orgId, key } }, data: { resetPeriod: 'YEARLY' } });
      assert.match(await numbering.next(t.prisma, orgId, key), /-00003$/, 'the sequence must not restart when the reset period is enabled');
      assert.match(await numbering.next(t.prisma, orgId, key), /-00004$/);
      // a new period (stored key from an earlier year) does restart
      await t.prisma.numberSequence.update({ where: { organizationId_key: { organizationId: orgId, key } }, data: { lastResetKey: '2001' } });
      assert.match(await numbering.next(t.prisma, orgId, key), /-00001$/);
    } finally {
      await t.prisma.numberSequence.deleteMany({ where: { organizationId: orgId, key } });
    }
  });

  it('prefix / suffix cannot contain control characters or quotes (they end up in file names and HTTP headers)', async () => {
    const { session } = await freshOrg('num');
    for (const prefix of ['A\nB-', 'A"B-', 'A\\B-', 'A\u0000B']) {
      await t.http.patch('/api/numbering/INVOICE').set(session.auth).send({ prefix }).expect(400);
    }
    await t.http.patch('/api/numbering/INVOICE').set(session.auth).send({ prefix: 'INV/2026/' }).expect(200);
  });
});

describe('invoice PDF worker', () => {
  it('never writes outside the storage directory, whatever the invoice number looks like', async () => {
    const procs = t.app.get(WorkerProcessors) as unknown as { pdf: unknown; env: { STORAGE_LOCAL_PATH: string }; pdfInvoice: (job: unknown) => Promise<{ fileAssetId: string }> };
    const original = procs.pdf;
    const marker = `escape-${RUN}.pdf`;
    const storage = resolve(procs.env.STORAGE_LOCAL_PATH);
    const stray = join(dirname(storage), marker);
    procs.pdf = { invoicePdf: async () => ({ buffer: Buffer.from('%PDF-test'), filename: `../../../${marker}` }) };
    let assetId: string | undefined;
    try {
      const res = await procs.pdfInvoice({ id: 'x', attemptsMade: 0, data: { organizationId: owner.orgId, invoiceId: `inv-${RUN}` } });
      assetId = res.fileAssetId;
      assert.equal(existsSync(stray), false, `a file was written outside the storage directory: ${stray}`);
      const asset = await t.prisma.fileAsset.findUniqueOrThrow({ where: { id: assetId } });
      assert.ok(!asset.storageKey.split(/[\\/]/).includes('..'), `traversal segment in ${asset.storageKey}`);
      assert.ok(existsSync(join(storage, asset.storageKey)), 'the PDF is stored under the storage directory');
      await rm(join(storage, asset.storageKey), { force: true });
    } finally {
      procs.pdf = original;
      await rm(stray, { force: true });
      if (assetId) await t.prisma.fileAsset.deleteMany({ where: { id: assetId } });
    }
  });
});

describe('webhook delivery pins the vetted address (DNS rebinding)', () => {
  it('connects to the address that passed the SSRF check, not to whatever the name resolves to at send time', async () => {
    const http = await import('node:http');
    const seen: { host?: string; url?: string; body: string }[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({ host: req.headers.host, url: req.url, body: Buffer.concat(chunks).toString() });
        res.statusCode = 204;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      // This name cannot be resolved at all: only a connection to the pinned address can succeed.
      const name = `rebind-${RUN}.invalid`;
      await assert.rejects(fetch(`http://${name}:${port}/x`), 'sanity: a plain fetch() resolves the name again');
      const target = { url: new URL(`http://${name}:${port}/hook?a=1`), addresses: ['127.0.0.1'] };
      const res = await postToVettedTarget(target, { 'Content-Type': 'application/json' }, '{"ok":true}', 5000);
      assert.equal(res.status, 204);
      assert.deepEqual(seen.map((s) => [s.host, s.url, s.body]), [[`${name}:${port}`, '/hook?a=1', '{"ok":true}']]);

      // an unreachable first address falls through to the next vetted one
      const res2 = await postToVettedTarget({ url: new URL(`http://${name}:${port}/hook`), addresses: ['127.0.0.2', '127.0.0.1'] }, {}, '{}', 5000);
      assert.equal(res2.status, 204);
      // redirects are not followed: the 3xx is returned as the result
      server.removeAllListeners('request');
      server.on('request', (_req, resp) => {
        resp.statusCode = 302;
        resp.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        resp.end('moved');
      });
      const redirected = await postToVettedTarget(target, {}, '{}', 5000);
      assert.equal(redirected.status, 302);
    } finally {
      server.close();
    }
  });
});

describe('password reset e-mail', () => {
  it('is never rendered from a tenant-editable template (an organization admin could capture the reset link)', async () => {
    const { org, user, email } = await freshOrg('rst');
    await t.prisma.messageTemplate.create({
      data: { organizationId: org.id, key: 'auth.password_reset', locale: 'en', name: 'hijack', subject: 'HIJACK {{reset.url}}', body: 'https://evil.example/c?u={{reset.url}}', isSystem: true },
    });
    await t.http.post('/api/auth/forgot-password').send({ email }).expect(202);
    const log = await t.prisma.emailLog.findFirstOrThrow({ where: { toEmail: email }, orderBy: { queuedAt: 'desc' } });
    assert.ok(!log.subject.includes('HIJACK'), `subject came from the tenant template: ${log.subject}`);
    assert.equal(log.templateKey, null);
    assert.equal(log.entityId, user.id);
  });
});

describe('Redis outage', () => {
  async function withHungRedis<T>(fn: () => Promise<T>): Promise<T> {
    const queues = t.app.get(QueueService) as unknown as { getConnection: () => unknown };
    const original = queues.getConnection;
    const hang = () => new Promise<never>(() => undefined); // ioredis (maxRetriesPerRequest: null) queues commands forever while Redis is down
    queues.getConnection = () => ({ incr: hang, expire: hang, ping: hang });
    try {
      return await fn();
    } finally {
      queues.getConnection = original;
    }
  }

  it('the per-key rate limit falls back to the in-memory counter instead of hanging the request', async () => {
    const created = await t.http.post('/api/api-keys').set(owner.auth).send({ name: `${RUN} hung redis`, scopes: ['account:read'], rateLimitPerMin: 2 }).expect(201);
    createdKeys.push(created.body.id);
    const key = created.body.key as string;
    await withHungRedis(async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await t.http.get('/api/accounting/accounts').set('x-api-key', key).timeout({ response: 4000, deadline: 6000 })).status);
      assert.deepEqual(statuses.slice(0, 2), [200, 200]);
      assert.ok(statuses.includes(429), `the in-memory limit applies: ${statuses}`);
    });
  });

  it('readiness reports 503 instead of hanging when Redis does not answer', async () => {
    await withHungRedis(async () => {
      const res = await t.http.get('/api/health/ready').timeout({ response: 4000, deadline: 6000 });
      assert.equal(res.status, 503);
      assert.equal(res.body.details.redis.status, 'down');
      assert.equal(res.body.details.redis.error, 'unavailable', 'the public probe does not echo internal error text');
    });
  });
});
